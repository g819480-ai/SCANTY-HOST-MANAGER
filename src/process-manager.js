
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { getDatabase } = require("./database");
const { decryptSession } = require("./security");
const { getTemplate } = require("./catalogue");

const BOT_ROOT = process.env.BOT_ROOT || "/opt/scanty/bots";
const running = new Map();
const restarting = new Set();

function safeId(id) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(String(id))) {
    throw new Error("Invalid deployment ID");
  }
  return String(id);
}

function appendLog(deploymentId, message) {
  const db = getDatabase();

  return db.collection("managed_bots").updateOne(
    { deploymentId },
    {
      $push: {
        logs: {
          $each: [{
            time: new Date(),
            message: String(message).slice(0, 4000)
          }],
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

function runCommand(command, args, cwd, onOutput) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    child.stdout.on("data", data => onOutput(data.toString()));
    child.stderr.on("data", data => onOutput(data.toString()));

    child.on("error", reject);

    child.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

async function prepareRepository(record, template, directory) {
  if (!fs.existsSync(path.join(directory, ".git"))) {
    fs.rmSync(directory, { recursive: true, force: true });
    fs.mkdirSync(directory, { recursive: true });

    const repositoryUrl =
      `https://github.com/${template.repository}.git`;

    await runCommand(
      "git",
      [
        "clone",
        "--depth",
        "1",
        "--branch",
        template.branch,
        repositoryUrl,
        directory
      ],
      BOT_ROOT,
      message => appendLog(record.deploymentId, message)
    );
  }

  const packageFile = path.join(directory, "package.json");

  if (!fs.existsSync(packageFile)) {
    throw new Error("Bot repository has no package.json");
  }

  await runCommand(
    "npm",
    ["install", "--no-audit", "--no-fund"],
    directory,
    message => appendLog(record.deploymentId, message)
  );
}

async function startBot(deploymentId) {
  deploymentId = safeId(deploymentId);

  if (running.has(deploymentId)) {
    return { status: "already_running" };
  }

  const db = getDatabase();
  const collection = db.collection("managed_bots");

  const record = await collection.findOne({ deploymentId });

  if (!record) throw new Error("Bot deployment not found");

  const template = getTemplate(record.botId);

  if (!template || template.enabled === false || !template.repository) {
    throw new Error("This bot template is not enabled");
  }

  await setStatus(deploymentId, "provisioning");

  const directory = path.join(BOT_ROOT, deploymentId);

  try {
    fs.mkdirSync(BOT_ROOT, { recursive: true });

    await prepareRepository(record, template, directory);

    const latest = await collection.findOne({ deploymentId });

    if (!latest || latest.desiredState !== "running") {
      await setStatus(deploymentId, "stopped");
      return { status: "stopped" };
    }

    const session = decryptSession(record.encryptedSession);

    const env = {
      ...process.env,
      ...template.extraEnv,
      [template.sessionVariable]: session,
      SCANTY_HOST_DEPLOYMENT_ID: deploymentId
    };

    const [command, ...args] = template.startCommand;

    const child = spawn(command, args, {
      cwd: directory,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    running.set(deploymentId, child);

    child.stdout.on("data", data => {
      appendLog(deploymentId, data.toString()).catch(() => {});
    });

    child.stderr.on("data", data => {
      appendLog(deploymentId, data.toString()).catch(() => {});
    });

    child.on("error", error => {
      appendLog(deploymentId, error.message).catch(() => {});
    });

    child.on("close", async code => {
      running.delete(deploymentId);

      const current = await collection.findOne({ deploymentId });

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
      lastExitCode: null
    });

    await appendLog(deploymentId, "Bot process started");

    return { status: "running" };
  } catch (error) {
    await setStatus(deploymentId, "failed", {
      lastError: error.message
    });

    await appendLog(deploymentId, `Startup failed: ${error.message}`);

    throw error;
  }
}

function scheduleRestart(deploymentId) {
  if (restarting.has(deploymentId)) return;

  restarting.add(deploymentId);

  setTimeout(async () => {
    restarting.delete(deploymentId);

    try {
      const record = await getDatabase()
        .collection("managed_bots")
        .findOne({ deploymentId });

      if (record?.desiredState === "running") {
        await startBot(deploymentId);
      }
    } catch (error) {
      appendLog(
        deploymentId,
        `Automatic restart failed: ${error.message}`
      ).catch(() => {});
    }
  }, 10000);
}

async function stopBot(deploymentId) {
  deploymentId = safeId(deploymentId);

  const collection = getDatabase().collection("managed_bots");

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

  const child = running.get(deploymentId);

  if (child) {
    child.kill("SIGTERM");

    setTimeout(() => {
      if (running.get(deploymentId) === child) {
        child.kill("SIGKILL");
      }
    }, 10000);
  } else {
    await setStatus(deploymentId, "stopped");
  }

  return { status: "stopping" };
}

async function recoverBots() {
  const collection = getDatabase().collection("managed_bots");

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
