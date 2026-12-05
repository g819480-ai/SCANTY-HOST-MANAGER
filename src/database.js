
const { MongoClient } = require("mongodb");

let client;
let database;

async function connectDatabase() {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB || "scanty_host_manager";

  if (!uri) {
    throw new Error("MONGODB_URI is required");
  }

  client = new MongoClient(uri, {
    maxPoolSize: 20,
    retryWrites: true
  });

  await client.connect();
  database = client.db(dbName);

  await database.collection("managed_bots").createIndex(
    { deploymentId: 1 },
    { unique: true }
  );

  await database.collection("managed_bots").createIndex(
    { userId: 1, createdAt: -1 }
  );

  console.log("MongoDB manager storage connected");
  return database;
}

function getDatabase() {
  if (!database) {
    throw new Error("Database is not connected");
  }

  return database;
}

async function closeDatabase() {
  if (client) await client.close();
}

module.exports = {
  connectDatabase,
  getDatabase,
  closeDatabase
};
