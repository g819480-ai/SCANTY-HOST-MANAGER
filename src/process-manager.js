
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { getDatabase } = require("./database");
const { decryptSession } = require("./security");
const { getTemplate } = require("./catalogue");

const BOT_ROOT = process.env.BOT_ROOT || "/opt/scanty/bots";

const running = new Map();
const starting = new Set();
const restartTimers = new Map();

let shuttingDown = false;

function safeId(id) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(String(id))) {
    throw new Error("Invalid deployment ID");
  }

  return String(id);
}

function appendLog(deploymentId, message) {
  return getDatabase().collection("managed_bots").updateOne(
    { deploymentId },
    {
      $push: {
        logs: {
          $each: [
            {
              time: new Date(),
              message: String(message).slice(0, 4000)
            }
          ],
          $slice: -500
        }
      }
    }
  );
}

function setStatus(deploymentId, status, extra = {}) {
  return getDatabase().collection("managed_bots").updateOne(
    { deploymentId },
    {
      $set: {
        status,
        ...extra,
        updatedAt: new Date()
      }
    }
  );
}

function safeCommandEnvironment(directory) {
  return {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: directory,
    CI: "true",
    npm_config_update_notifier: "false"
  };
}

function parseCommand(value) {
  let parts;

  // Support old catalogue commands stored as arrays.
  if (Array.isArray(value)) {
    parts = value;
  } else if (typeof value === "string") {
    parts = value.trim().split(/\s+/);
  } else {
    throw new Error("Command is missing");
  }

  if (!parts.length) {
    throw new Error("Command is empty");
  }

  const [command, ...args] = parts;

  if (
    typeof command !== "string" ||
    !/^[a-zA-Z0-9_.-]+$/.test(command) ||
    args.some(arg =>
      typeof arg !== "string" ||
      /[;&|$<>`\\\n\r]/.test(arg)
    )
  ) {
    throw new Error("Invalid command");
  }

  return [command, args];
}

function runCommand(command, args, cwd, onOutput) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: safeCommandEnvironment(cwd),
      stdio: ["ignore", "pipe", "pipe"]
    });

    child.stdout.on("data", data => {
      onOutput(data.toString());
    });

    child.stderr.on("data", data => {
      onOutput(data.toString());
    });

    child.on("error", reject);

    child.on("close", code => {
      if (code === 0) {
        return resolve();
      }

      reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

async function prepareRepository(record, template, directory) {
  fs.mkdirSync(BOT_ROOT, { recursive: true });

  if (!fs.existsSync(path.join(directory, ".git"))) {
    fs.rmSync(directory, {
      recursive: true,
      force: true
    });

    fs.mkdirSync(directory, {
      recursive: true
    });

    const repositoryUrl =
      `https://github.com/${template.repository}.git`;

    await runCommand(
      "git",
      [
        "clone",
        "--depth",
        "1",
        "--branch",
        template.branch || "main",
        repositoryUrl,
        directory
      ],
      BOT_ROOT,
      message => {
        appendLog(record.deploymentId, message).catch(() => {});
      }
    );
  }

  if (!fs.existsSync(path.join(directory, "package.json"))) {
    throw new Error("Bot repository has no package.json");
  }

  const buildCommand =
    template.buildCommand || "npm install";

  const [command, args] = parseCommand(buildCommand);

  if (
    command === "npm" &&
    !args.includes("install") &&
    !args.includes("ci")
  ) {
    throw new Error(
      "Only npm install or npm ci build commands are supported"
    );
  }

  const finalArgs =
    command === "npm" &&
    !args.includes("--no-audit")
      ? [...args, "--no-audit", "--no-fund"]
      : args;

  await runCommand(
    command,
    finalArgs,
    directory,
    message => {
      appendLog(record.deploymentId, message).catch(() => {});
    }
  );
}

async function startBot(deploymentId) {
  deploymentId = safeId(deploymentId);

  if (shuttingDown) {
    throw new Error("Manager is shutting down");
  }

  if (running.has(deploymentId)) {
    return { status: "already_running" };
  }

  if (starting.has(deploymentId)) {
    return { status: "provisioning" };
  }

  starting.add(deploymentId);

  try {
    const collection =
      getDatabase().collection("managed_bots");

    const record = await collection.findOne({
      deploymentId
    });

    if (!record) {
      throw new Error("Bot deployment not found");
    }

    // Use the saved Vercel configuration for new deployments.
    // Keep catalogue fallback for existing deployments.
    const template =
      record.templateConfig || getTemplate(record.botId);

    if (
      !template ||
      !template.repository ||
      !template.startCommand ||
      !(template.sessionVariable || template.sessionEnvVar)
    ) {
      throw new Error(
        "Bot deployment configuration is unavailable"
      );
    }

    await setStatus(deploymentId, "provisioning");

    const directory = path.join(
      BOT_ROOT,
      deploymentId
    );

    await prepareRepository(
      record,
      template,
      directory
    );

    const latest = await collection.findOne({
      deploymentId
    });

    if (!latest || latest.desiredState !== "running") {
      await setStatus(deploymentId, "stopped");

      return { status: "stopped" };
    }

    const session = decryptSession(
      latest.encryptedSession
    );

    const sessionVariable =
      template.sessionVariable ||
      template.sessionEnvVar;

    // Manager secrets are never passed to bot processes.
    const childEnv = {
      PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
      HOME: directory,
      NODE_ENV: "production",
      TZ: "Africa/Accra",
      ...(template.extraEnv || {}),
      [sessionVariable]: session,
      SCANTY_HOST_DEPLOYMENT_ID: deploymentId
    };

    const [command, args] = parseCommand(
      template.startCommand
    );

    const child = spawn(command, args, {
      cwd: directory,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"]
    });

    running.set(deploymentId, child);

    child.stdout.on("data", data => {
      appendLog(
        deploymentId,
        data.toString()
      ).catch(() => {});
    });

    child.stderr.on("data", data => {
      appendLog(
        deploymentId,
        data.toString()
      ).catch(() => {});
    });

    child.on("error", error => {
      appendLog(
        deploymentId,
        error.message
      ).catch(() => {});
    });

    child.on("close", async code => {
      running.delete(deploymentId);

      if (shuttingDown) return;

      const current = await collection.findOne({
        deploymentId
      });

      if (!current) return;

      if (current.desiredState === "stopped") {
        await setStatus(deploymentId, "stopped");
        return;
      }

      await setStatus(deploymentId, "crashed", {
        lastExitCode: code
      });

      appendLog(
        deploymentId,
        `Bot process exited with code ${code}`
      ).catch(() => {});

      scheduleRestart(deploymentId);
    });

    await setStatus(deploymentId, "running", {
      processStartedAt: new Date(),
      lastExitCode: null,
      restartAttempts: 0
    });

    await appendLog(
      deploymentId,
      "Bot process started"
    );

    return { status: "running" };

  } catch (error) {
    await setStatus(deploymentId, "failed", {
      lastError: error.message
    }).catch(() => {});

    await appendLog(
      deploymentId,
      `Startup failed: ${error.message}`
    ).catch(() => {});

    throw error;

  } finally {
    starting.delete(deploymentId);
  }
}

function scheduleRestart(deploymentId) {
  if (
    shuttingDown ||
    restartTimers.has(deploymentId)
  ) {
    return;
  }

  const timer = setTimeout(async () => {
    restartTimers.delete(deploymentId);

    try {
      const collection =
        getDatabase().collection("managed_bots");

      const record = await collection.findOne({
        deploymentId
      });

      if (
        !record ||
        record.desiredState !== "running"
      ) {
        return;
      }

      const attempts = Number(
        record.restartAttempts || 0
      );

      if (attempts >= 10) {
        await setStatus(deploymentId, "failed", {
          lastError: "Automatic restart limit reached"
        });

        await appendLog(
          deploymentId,
          "Automatic restart stopped after 10 attempts"
        );

        return;
      }

      await collection.updateOne(
        { deploymentId },
        {
          $inc: {
            restartAttempts: 1
          }
        }
      );

      await startBot(deploymentId);

    } catch (error) {
      appendLog(
        deploymentId,
        `Automatic restart failed: ${error.message}`
      ).catch(() => {});
    }

  }, 10000);

  restartTimers.set(deploymentId, timer);
}

async function stopBot(deploymentId) {
  deploymentId = safeId(deploymentId);

  const collection =
    getDatabase().collection("managed_bots");

  const record = await collection.findOne({
    deploymentId
  });

  if (!record) {
    throw new Error("Bot deployment not found");
  }

  await collection.updateOne(
    { deploymentId },
    {
      $set: {
        desiredState: "stopped",
        status: "stopping",
        updatedAt: new Date()
      }
    }
  );

  const timer = restartTimers.get(deploymentId);

  if (timer) {
    clearTimeout(timer);
    restartTimers.delete(deploymentId);
  }

  const child = running.get(deploymentId);

  if (child) {
    await new Promise(resolve => {
      const timeout = setTimeout(() => {
        if (running.get(deploymentId) === child) {
          child.kill("SIGKILL");
        }

        resolve();
      }, 12000);

      child.once("close", () => {
        clearTimeout(timeout);
        resolve();
      });

      child.kill("SIGTERM");
    });
  }

  await setStatus(deploymentId, "stopped");

  return {
    status: "stopped"
  };
}

async function recoverBots() {
  const collection =
    getDatabase().collection("managed_bots");

  const cursor = collection.find({
    desiredState: "running"
  });

  for await (const record of cursor) {
    startBot(record.deploymentId).catch(error => {
      console.error(
        `Recovery failed for ${record.deploymentId}:`,
        error.message
      );
    });
  }
}

function stopAllProcesses() {
  shuttingDown = true;

  for (const timer of restartTimers.values()) {
    clearTimeout(timer);
  }

  restartTimers.clear();

  for (const child of running.values()) {
    child.kill("SIGTERM");
  }
}

module.exports = {
  startBot,
  stopBot,
  recoverBots,
  stopAllProcesses
};
