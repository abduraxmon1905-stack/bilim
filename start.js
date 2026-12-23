const { fork } = require("child_process");
const path = require("path");

function runBot(name, filePath, cwd) {
  console.log(`🚀 [${name}] ishga tushirilmoqda...`);
  const child = fork(path.join(__dirname, filePath), [], {
    cwd: path.join(__dirname, cwd),
    env: process.env,
    stdio: "inherit",
  });

  child.on("exit", (code) => {
    console.log(
      `⚠️ [${name}] to'xtadi (kod: ${code}). 5 soniyadan keyin qayta yoqiladi...`,
    );
    setTimeout(() => runBot(name, filePath, cwd), 5000);
  });
}

// 1. PUBG Shop Bot backend (asosiy PORT'ni ushlab turadi)
runBot(
  "PUBG-SHOP",
  "pubg-shop-bot/backend/src/index.js",
  "pubg-shop-bot/backend",
);

// 2. Ariza boti
runBot("ARIZA", "ariza/bot.js", "ariza");

// 3. Psixologiya boti
runBot("PSIXOLOGIYA", "psixologiysa/bot.js", "psixologiysa");
