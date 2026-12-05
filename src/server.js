
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const crypto = require("node:crypto");

const { connectDatabase, getDatabase, closeDatabase } = require("./database");
const { encryptSession, decryptSession } = require("./security");
const { getTemplate } = require("./catalogue");

const {
  startBot,
  stopBot,
  recoverBots,
  stopAllProcesses
} = require("./process-manager");

const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "30kb" }));

const PORT = Number(process.env.PORT || 10000);

function authenticate(req, res, next) {
  const supplied = req.get("x-manager-key") || "";
  const expected = process.env.MANAGER_API_KEY || "";

  if (!expected) {
    return res.status(503).json({
      success: false,
      error: "Manager API key is not configured"
    });
  }

  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized"
    });
  }

  next();
}

function validId(value) {
  return typeof value === "string" &&
    /^[a-zA-Z0-9_-]{8,100}$/.test(value);
}

function validCommand(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    !/[;&|$<>`\\\n\r]/.test(value);
}

function normalizeBotConfig(botConfig, botId) {
  if (!botConfig || typeof botConfig !== "object") {
    return getTemplate(botId);
  }

  const config = {
    name: String(botConfig.name || botId).slice(0, 80),
    repository: String(botConfig.repository || ""),
    branch: String(botConfig.branch || "main"),
    buildCommand: String(botConfig.buildCommand || "npm install"),
    startCommand: String(botConfig.startCommand || ""),
    sessionVariable: String(botConfig.sessionEnvVar || "SESSION_ID"),
    extraEnv: botConfig.extraEnv || {}
  };

  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(config.repository)) {
    throw new Error("Invalid repository");
  }

  if (!/^[A-Za-z0-9_./-]{1,100}$/.test(config.branch)) {
    throw new Error("Invalid branch");
  }

  if (!validCommand(config.buildCommand) || !validCommand(config.startCommand)) {
    throw new Error("Invalid build or start command");
  }

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.sessionVariable)) {
    throw new Error("Invalid session environment variable");
  }

  if (
    !config.extraEnv ||
    typeof config.extraEnv !== "object" ||
    Array.isArray(config.extraEnv)
  ) {
    throw new Error("Invalid environment variables");
  }

  for (const [key, value] of Object.entries(config.extraEnv)) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      typeof value !== "string" ||
      value.length > 20000
    ) {
      throw new Error("Invalid environment variable");
    }
  }

  return config;
}

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "SCANTY HOST Multi-Session Manager",
    status: "online"
  });
});

app.use("/api", authenticate);

/* CREATE DEPLOYMENT */
app.post("/api/bots/create", async (req, res) => {
  try {
    const {
      deploymentId,
      userId,
      botId,
      sessionId,
      botConfig
    } = req.body || {};

    if (
      !validId(deploymentId) ||
      typeof userId !== "string" ||
      !userId.trim() ||
      typeof botId !== "string" ||
      typeof sessionId !== "string" ||
      !sessionId.trim() ||
      sessionId.length > 20000
    ) {
      return res.status(400).json({
        success: false,
        error: "Invalid deployment details"
      });
    }

    const template = normalizeBotConfig(botConfig, botId);

    if (
      !template ||
      template.enabled === false ||
      !template.repository
    ) {
      return res.status(400).json({
        success: false,
        error: "Bot template is unavailable"
      });
    }

    const collection = getDatabase().collection("managed_bots");
    const existing = await collection.findOne({ deploymentId });

    if (existing) {
      if (
        existing.userId !== userId ||
        existing.botId !== botId
      ) {
        return res.status(409).json({
          success: false,
          error: "Deployment ID already exists"
        });
      }

      return res.status(200).json({
        success: true,
        deploymentId,
        status: existing.status,
        message: "Deployment already exists"
      });
    }

    const now = new Date();

    await collection.insertOne({
      deploymentId,
      userId,
      botId,
      botName: template.name,
      repository: template.repository,
      branch: template.branch,

      templateConfig: {
        name: template.name,
        repository: template.repository,
        branch: template.branch,
        buildCommand: template.buildCommand || "npm install",
        startCommand: template.startCommand,
        sessionVariable: template.sessionVariable,
        extraEnv: template.extraEnv || {}
      },

      encryptedSession: encryptSession(sessionId.trim()),
      desiredState: "running",
      status: "queued",
      restartAttempts: 0,
      logs: [],
      createdAt: now,
      updatedAt: now
    });

    startBot(deploymentId).catch(error => {
      console.error("Bot startup error:", error.message);
    });

    return res.status(202).json({
      success: true,
      deploymentId,
      status: "queued"
    });
  } catch (error) {
    console.error("Create deployment error:", error);

    return res.status(400).json({
      success: false,
      error: error.message || "Unable to create deployment"
    });
  }
});

/* START */
app.post("/api/bots/:id/start", async (req, res) => {
  try {
    const deploymentId = req.params.id;

    if (!validId(deploymentId)) {
      return res.status(400).json({ success: false });
    }

    const collection = getDatabase().collection("managed_bots");

    const result = await collection.updateOne(
      { deploymentId },
      {
        $set: {
          desiredState: "running",
          updatedAt: new Date()
        }
      }
    );

    if (!result.matchedCount) {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    startBot(deploymentId).catch(error => {
      console.error("Start error:", error.message);
    });

    return res.status(202).json({
      success: true,
      deploymentId,
      status: "starting"
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Unable to start bot"
    });
  }
});

/* STOP */
app.post("/api/bots/:id/stop", async (req, res) => {
  try {
    const result = await stopBot(req.params.id);

    return res.json({
      success: true,
      deploymentId: req.params.id,
      ...result
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/* RESTART */
app.post("/api/bots/:id/restart", async (req, res) => {
  try {
    const deploymentId = req.params.id;

    if (!validId(deploymentId)) {
      return res.status(400).json({ success: false });
    }

    const collection = getDatabase().collection("managed_bots");
    const record = await collection.findOne({ deploymentId });

    if (!record) {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    await stopBot(deploymentId);

    await collection.updateOne(
      { deploymentId },
      {
        $set: {
          desiredState: "running",
          status: "queued",
          updatedAt: new Date()
        }
      }
    );

    startBot(deploymentId).catch(error => {
      console.error("Restart error:", error.message);
    });

    return res.status(202).json({
      success: true,
      deploymentId,
      status: "restarting"
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Unable to restart bot"
    });
  }
});

/* STATUS */
app.get("/api/bots/:id/status", async (req, res) => {
  try {
    const record = await getDatabase()
      .collection("managed_bots")
      .findOne(
        { deploymentId: req.params.id },
        {
          projection: {
            encryptedSession: 0,
            logs: 0
          }
        }
      );

    if (!record) {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    return res.json({
      success: true,
      deploymentId: record.deploymentId,
      botId: record.botId,
      botName: record.botName,
      status: record.status,
      desiredState: record.desiredState,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      lastError: record.lastError || null
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Unable to retrieve status"
    });
  }
});

/* LOGS */
app.get("/api/bots/:id/logs", async (req, res) => {
  try {
    const record = await getDatabase()
      .collection("managed_bots")
      .findOne(
        { deploymentId: req.params.id },
        {
          projection: {
            logs: 1,
            deploymentId: 1
          }
        }
      );

    if (!record) {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    return res.json({
      success: true,
      deploymentId: record.deploymentId,
      logs: record.logs || []
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Unable to retrieve logs"
    });
  }
});

/* MANAGE DEPLOYMENT */
app.get("/api/bots/:id/manage", async (req, res) => {
  try {
    const deploymentId = req.params.id;

    if (!validId(deploymentId)) {
      return res.status(400).json({
        success: false,
        error: "Invalid deployment ID"
      });
    }

    const record = await getDatabase()
      .collection("managed_bots")
      .findOne({ deploymentId });

    if (!record || record.status === "deleted") {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    const config = record.templateConfig || {};
    const sessionVariable =
      config.sessionVariable || "SESSION_ID";

    const session = decryptSession(record.encryptedSession);

    const envVars = [
      ...Object.entries(config.extraEnv || {}).map(
        ([key, value]) => ({
          key,
          value
        })
      ),
      {
        key: sessionVariable,
        value: session
      }
    ];

    return res.json({
      success: true,
      deploymentId,
      name: record.botName,
      sessionKey: sessionVariable,
      envVars
    });
  } catch (error) {
    console.error("Manage config error:", error);

    return res.status(500).json({
      success: false,
      error: "Unable to retrieve deployment configuration"
    });
  }
});

app.post("/api/bots/:id/manage", async (req, res) => {
  try {
    const deploymentId = req.params.id;
    const { envVars } = req.body || {};

    if (!validId(deploymentId) || !Array.isArray(envVars)) {
      return res.status(400).json({
        success: false,
        error: "Invalid management request"
      });
    }

    if (
      envVars.length > 100 ||
      envVars.some(item =>
        !item ||
        typeof item.key !== "string" ||
        typeof item.value !== "string" ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.key) ||
        item.value.length > 20000
      )
    ) {
      return res.status(400).json({
        success: false,
        error: "Invalid environment variables"
      });
    }

    const keys = envVars.map(item => item.key);

    if (new Set(keys).size !== keys.length) {
      return res.status(400).json({
        success: false,
        error: "Duplicate environment variable keys"
      });
    }

    const collection = getDatabase().collection("managed_bots");
    const record = await collection.findOne({ deploymentId });

    if (!record || record.status === "deleted") {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    if (
      ["queued", "provisioning", "stopping"].includes(record.status)
    ) {
      return res.status(409).json({
        success: false,
        error: "Wait until the current deployment operation finishes"
      });
    }

    const config = record.templateConfig || {};
    const sessionVariable =
      config.sessionVariable || "SESSION_ID";

    const sessionEntry = envVars.find(
      item => item.key === sessionVariable
    );

    if (!sessionEntry || !sessionEntry.value.trim()) {
      return res.status(400).json({
        success: false,
        error: `${sessionVariable} is required`
      });
    }

    const extraEnv = {};

    for (const item of envVars) {
      if (item.key !== sessionVariable) {
        extraEnv[item.key] = item.value;
      }
    }

    await stopBot(deploymentId);

    await collection.updateOne(
      { deploymentId },
      {
        $set: {
          encryptedSession: encryptSession(sessionEntry.value.trim()),
          "templateConfig.extraEnv": extraEnv,
          desiredState: "running",
          status: "queued",
          updatedAt: new Date()
        }
      }
    );

    startBot(deploymentId).catch(error => {
      console.error("Manage restart error:", error.message);
    });

    return res.status(202).json({
      success: true,
      deploymentId,
      status: "restarting",
      message: "Configuration saved. Bot is restarting."
    });
  } catch (error) {
    console.error("Manage deployment error:", error);

    return res.status(500).json({
      success: false,
      error: error.message || "Unable to update deployment"
    });
  }
});

/* DELETE DEPLOYMENT */
app.delete("/api/bots/:id", async (req, res) => {
  try {
    const deploymentId = req.params.id;

    if (!validId(deploymentId)) {
      return res.status(400).json({
        success: false,
        error: "Invalid deployment ID"
      });
    }

    const collection = getDatabase().collection("managed_bots");

    const record = await collection.findOne({ deploymentId });

    if (!record) {
      return res.status(404).json({
        success: false,
        error: "Deployment not found"
      });
    }

    // Stop the bot before removing its active credentials.
    await stopBot(deploymentId);

    await collection.updateOne(
      { deploymentId },
      {
        $set: {
          desiredState: "stopped",
          status: "deleted",
          deletedAt: new Date(),
          updatedAt: new Date()
        },
        $unset: {
          encryptedSession: ""
        }
      }
    );

    return res.json({
      success: true,
      deploymentId,
      status: "deleted",
      message: "Deployment deleted successfully"
    });
  } catch (error) {
    console.error("Delete deployment error:", error);

    return res.status(500).json({
      success: false,
      error: error.message || "Unable to delete deployment"
    });
  }
});

async function shutdown(signal) {
  console.log(`${signal} received. Shutting down...`);

  stopAllProcesses();

  try {
    await closeDatabase();
  } finally {
    process.exit(0);
  }
}

async function main() {
  await connectDatabase();

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`SCANTY HOST Manager listening on ${PORT}`);
  });

  await recoverBots();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

main().catch(error => {
  console.error("Manager startup failed:", error);
  process.exit(1);
});
