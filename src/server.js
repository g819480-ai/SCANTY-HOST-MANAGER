
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const crypto = require("node:crypto");

const { connectDatabase, getDatabase, closeDatabase } =
  require("./database");

const { encryptSession } = require("./security");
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

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "SCANTY HOST Multi-Session Manager",
    status: "online"
  });
});

app.use("/api", authenticate);

/*
 * Create a deployment and start its bot.
 */
app.post("/api/bots/create", async (req, res) => {
  try {
    const {
      deploymentId,
      userId,
      botId,
      sessionId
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

    const template = getTemplate(botId);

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
      encryptedSession: encryptSession(sessionId.trim()),
      desiredState: "running",
      status: "queued",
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

    return res.status(500).json({
      success: false,
      error: "Unable to create deployment"
    });
  }
});

/*
 * Start an existing deployment.
 */
app.post("/api/bots/:id/start", async (req, res) => {
  try {
    const deploymentId = req.params.id;

    if (!validId(deploymentId)) {
      return res.status(400).json({ success: false });
    }

    const result = await getDatabase()
      .collection("managed_bots")
      .updateOne(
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
    console.error(error);

    return res.status(500).json({
      success: false,
      error: "Unable to start bot"
    });
  }
});

/*
 * Stop an existing deployment.
 */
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

/*
 * Restart an existing deployment.
 */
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

    setTimeout(() => {
      startBot(deploymentId).catch(error => {
        console.error("Restart error:", error.message);
      });
    }, 1500);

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

/*
 * Get deployment status.
 */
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

/*
 * Retrieve recent logs.
 */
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
