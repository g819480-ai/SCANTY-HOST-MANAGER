
const templates = {
  "keith-md": {
    name: "KEITH-MD",
    repository: "g819480-ai/Keith",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION",
    extraEnv: {}
  },
  "bwm-xmd": {
    name: "BWM-XMD",
    repository: "g819480-ai/BWM-XMD-GO-V2",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION",
    extraEnv: {
      MODE: "public",
      TIME_ZONE: "Africa/Accra"
    }
  },
  "gaaju-md-ultra": {
    name: "GAAJU-MD-ULTRA",
    repository: "g819480-ai/GAAJU-MD-ULTRA",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {
      MODE: "public",
      TIME_ZONE: "Africa/Accra"
    }
  },
  "dullah-xmd": {
    name: "DULLAH-XMD",
    repository: "g819480-ai/DULLAH-XMD",
    branch: "main",
    startCommand: ["node", "dullahxmd.js"],
    sessionVariable: "SESSION",
    extraEnv: {}
  },
  "cypherx": {
    name: "CYPHERX",
    repository: "g819480-ai/CypherX",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {}
  },
  "toxic-md": {
    name: "TOXIC-MD",
    repository: "g819480-ai/Toxic-MD",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION",
    extraEnv: {
      DEVICE: "default"
    }
  },
  "shehbaz-md": {
    name: "SHEHBAZ-MD",
    repository: "g819480-ai/Shehbaz-MD",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {}
  },
  "atassa-md": {
    name: "ATASSA-MD",
    repository: "g819480-ai/atassa",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {
      MODE: "public",
      TIME_ZONE: "Africa/Accra"
    }
  },
  "mega-md": {
    name: "MEGA-MD",
    repository: "g819480-ai/MEGA-MD",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {
      BOT_NAME: "MEGA-MD",
      BOT_OWNER: "SCANTY HOST",
      TIMEZONE: "Africa/Accra",
      PORT: "5000"
    }
  },
  "ultra-guru": {
    name: "ULTRA GURU",
    repository: "GuruhTech/ULTRA-GURU",
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {},
    enabled: false
  },
  "black-panther-md": {
    name: "BLACK PANTHER MD",
    repository: null,
    branch: "main",
    startCommand: ["node", "index.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {},
    enabled: false
  },
  "scanty-md": {
    name: "SCANTY MD BOT",
    repository: "g819480-ai/Mizuki",
    branch: "master",
    startCommand: ["node", "bot.js"],
    sessionVariable: "SESSION_ID",
    extraEnv: {}
  }
};

function getTemplate(id) {
  return templates[id] || null;
}

module.exports = { templates, getTemplate };
