require("dotenv").config();
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL topilmadi");

const isLocalDb =
  process.env.DATABASE_URL.includes("127.0.0.1") ||
  process.env.DATABASE_URL.includes("localhost");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isLocalDb ? false : { rejectUnauthorized: false },
});

pool.on("error", (e) => console.error("[DB]", e.message));

const addProfit = (cost, percent = 10) =>
  Math.ceil((cost * (100 + percent)) / 10000) * 100;

// [UC, Midasbuy tannarxi so'mda]
const PACKAGES = [
  [60, 12000],
  [325, 58000],
  [660, 115000],
  [1800, 285000],
  [3850, 570000],
  [8100, 1120000],
];

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id BIGINT PRIMARY KEY,
      full_name TEXT,
      username TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id SERIAL PRIMARY KEY,
      channel_id BIGINT NOT NULL,
      message_id BIGINT NOT NULL,
      description TEXT,
      price_uzs NUMERIC(12,2),
      status VARCHAR(20) DEFAULT 'available',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(channel_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS uc_packages (
      id SERIAL PRIMARY KEY,
      uc_amount INT NOT NULL UNIQUE,
      midasbuy_cost NUMERIC(12,2) NOT NULL,
      price_uzs NUMERIC(12,2) NOT NULL,
      is_active BOOLEAN DEFAULT TRUE
    );
    CREATE TABLE IF NOT EXISTS uc_orders (
      id SERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES users(telegram_id),
      package_id INT REFERENCES uc_packages(id),
      pubg_id VARCHAR(30) NOT NULL,
      nickname VARCHAR(100),
      base_price NUMERIC(12,2) NOT NULL,
      amount_uzs NUMERIC(12,2) NOT NULL,
      profit_uzs NUMERIC(12,2) NOT NULL,
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(
    `ALTER TABLE uc_orders ADD COLUMN IF NOT EXISTS nickname VARCHAR(100);`,
  );

  for (const [uc, cost] of PACKAGES) {
    await pool.query(
      `INSERT INTO uc_packages (uc_amount, midasbuy_cost, price_uzs)
       VALUES ($1,$2,$3)
       ON CONFLICT (uc_amount) DO UPDATE
       SET midasbuy_cost = $2, price_uzs = $3`,
      [uc, cost, addProfit(cost)],
    );
  }
}

module.exports = { pool, initDB, addProfit };

function buildDynamicRanges(prices) {
  if (!prices.length) return [];
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  if (minPrice === maxPrice) {
    return [
      {
        label: `💵 ${som(minPrice)}`,
        min: minPrice,
        max: maxPrice,
        count: prices.length,
      },
    ];
  }

  const steps = Math.min(4, prices.length);
  const stepSize =
    Math.ceil((maxPrice - minPrice) / steps / 10000) * 10000 || 50000;
  const start = Math.floor(minPrice / 10000) * 10000;
  const ranges = [];

  for (let i = 0; i < steps; i++) {
    const rMin = i === 0 ? start : start + i * stepSize + 1;
    const rMax = i === steps - 1 ? maxPrice : start + (i + 1) * stepSize;
    const count = prices.filter((p) => p >= rMin && p <= rMax).length;

    if (count > 0) {
      const fmt = (v) =>
        v >= 1_000_000
          ? `${(v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 1)} mln`
          : `${Math.round(v / 1000)} ming`;
      ranges.push({
        label: `💵 ${fmt(rMin)} – ${fmt(rMax)}`,
        min: rMin,
        max: rMax,
        count,
      });
    }
  }
  return ranges;
}

const saveUser = (u) =>
  pool.query(
    `INSERT INTO users (telegram_id, full_name, username) VALUES ($1,$2,$3)
     ON CONFLICT (telegram_id) DO UPDATE SET full_name=$2, username=$3`,
    [u.id, u.first_name || "", u.username || ""],
  );

const notify = (id, text, extra) =>
  bot.api
    .sendMessage(id, text, extra)
    .catch((e) => console.error("[SEND]", e.message));

const formatOrderCard = (o) => {
  const buyerTag = o.username
    ? `@${o.username}`
    : `<a href="tg://user?id=${o.user_id}">${o.full_name || "Mijoz"}</a>`;
  const statusMap = {
    pending: "⏳ To‘lov kutilmoqda",
    paid: "💰 To‘langan (UC kutmoqda)",
    completed: "✅ UC tashlangan",
    cancelled: "❌ Bekor qilingan",
  };
  return (
    `🧾 <b>Buyurtma #${o.id}</b> — ${statusMap[o.status] || o.status}\n` +
    `👤 Mijoz: ${buyerTag} (<code>${o.user_id}</code>)\n` +
    `💎 Paket: <b>${o.uc_amount} UC</b>\n` +
    `🎮 PUBG ID: <code>${o.pubg_id}</code> <i>(bosib nusxalang)</i>\n` +
    `🏷 Nickname: <b>${o.nickname || "—"}</b>\n` +
    `💵 To‘lov: <b>${som(o.amount_uzs)}</b> (foyda: ${som(o.profit_uzs)})\n` +
    `🕒 Vaqt: ${new Date(o.created_at).toLocaleString("ru-RU", { timeZone: "Asia/Tashkent" })}`
  );
};

const orderActionKb = (o) => {
  const kb = new InlineKeyboard();
  if (o.status === "paid") {
    kb.text("✅ UC tashlandi", `uc_done:${o.id}`).text(
      "❌ Bekor qilish",
      `uc_cancel:${o.id}`,
    );
  } else if (o.status === "pending") {
    kb.text("💰 Qo‘lda tasdiqlash", `uc_approve:${o.id}`).text(
      "❌ Bekor qilish",
      `uc_cancel:${o.id}`,
    );
  }
  return kb;
};

const mainMenuKb = (userId) => {
  const kb = new InlineKeyboard()
    .webApp("💎 UC / Olmos sotib olish", process.env.WEBAPP_URL)
    .row()
    .text("🎮 PUBG akkauntlar", "accounts");
  if (isAdmin(userId)) {
    kb.row().text("🛠 Admin panel", "admin_panel");
  }
  return kb;
};

const adminMenuKb = () =>
  new InlineKeyboard()
    .text("⏳ UC tushirish kerak", "admin_pending")
    .row()
    .text("📊 Oylik hisobot", "admin_stats")
    .text("🔎 Qidirish", "admin_search")
    .row()
    .text("📥 Jadval (CSV) yuklash", "admin_export")
    .row()
    .text("🏠 Bosh menyu", "home");

const mainMenuText = (name) =>
  `Salom, ${name}! 👋\nPastdagi <b>💎 Do‘kon</b> tugmasi orqali UC va Olmos sotib oling yoki sotuvdagi akkauntlarni ko‘ring.`;

bot.command("start", async (ctx) => {
  adminSearchWait.delete(ctx.from.id);
  await saveUser(ctx.from);
  await ctx.reply(mainMenuText(ctx.from.first_name), {
    parse_mode: "HTML",
    reply_markup: mainMenuKb(ctx.from.id),
  });
});

bot.command("admin", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  adminSearchWait.delete(ctx.from.id);
  await ctx.reply("🛠 <b>Admin panel</b>\nKerakli bo‘limni tanlang:", {
    parse_mode: "HTML",
    reply_markup: adminMenuKb(),
  });
});

bot.callbackQuery("admin_panel", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  adminSearchWait.delete(ctx.from.id);
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText("🛠 <b>Admin panel</b>\nKerakli bo‘limni tanlang:", {
      parse_mode: "HTML",
      reply_markup: adminMenuKb(),
    })
    .catch(() =>
      ctx.reply("🛠 <b>Admin panel</b>\nKerakli bo‘limni tanlang:", {
        parse_mode: "HTML",
        reply_markup: adminMenuKb(),
      }),
    );
});

// Oylik va bugungi hisobot
bot.callbackQuery("admin_stats", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  await ctx.answerCallbackQuery();

  const monthly = (
    await pool.query(
      `SELECT
         COUNT(*)::int AS orders_count,
         COALESCE(SUM(amount_uzs), 0) AS total_turnover,
         COALESCE(SUM(profit_uzs), 0) AS total_profit
       FROM uc_orders
       WHERE status IN ('paid', 'completed')
         AND created_at >= DATE_TRUNC('month', NOW())`,
    )
  ).rows[0];

  const today = (
    await pool.query(
      `SELECT
         COUNT(*)::int AS orders_count,
         COALESCE(SUM(amount_uzs), 0) AS total_turnover,
         COALESCE(SUM(profit_uzs), 0) AS total_profit
       FROM uc_orders
       WHERE status IN ('paid', 'completed')
         AND created_at >= DATE_TRUNC('day', NOW())`,
    )
  ).rows[0];

  const queueCount = (
    await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM uc_orders WHERE status = 'paid'`,
    )
  ).rows[0].cnt;

  const usersCount = (
    await pool.query(`SELECT COUNT(*)::int AS cnt FROM users`)
  ).rows[0].cnt;

  const backKb = new InlineKeyboard()
    .text("⏳ UC tushirish kerak", "admin_pending")
    .text("📥 Jadval (CSV)", "admin_export")
    .row()
    .text("🔙 Admin panel", "admin_panel")
    .text("🏠 Bosh menyu", "home");

  await ctx
    .editMessageText(
      `📊 <b>Savdo va foyda hisoboti</b>\n\n` +
        `📅 <b>Shu oy (joriy oy):</b>\n` +
        `• Buyurtmalar: <b>${monthly.orders_count} ta</b>\n` +
        `• Aylanma (tushgan pul): <b>${som(monthly.total_turnover)}</b>\n` +
        `• Sof foyda: <b>${som(monthly.total_profit)}</b>\n\n` +
        `☀️ <b>Bugun:</b>\n` +
        `• Buyurtmalar: <b>${today.orders_count} ta</b>\n` +
        `• Aylanma: <b>${som(today.total_turnover)}</b>\n` +
        `• Sof foyda: <b>${som(today.total_profit)}</b>\n\n` +
        `⏳ <b>Hozir UC kutayotganlar:</b> <b>${queueCount} ta</b>\n` +
        `👥 <b>Jami foydalanuvchilar:</b> <b>${usersCount} ta</b>`,
      { parse_mode: "HTML", reply_markup: backKb },
    )
    .catch(() => {});
});

// UC tushirish kerak bo'lgan buyurtmalar
bot.callbackQuery("admin_pending", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  await ctx.answerCallbackQuery();

  const { rows } = await pool.query(
    `SELECT o.*, p.uc_amount, u.full_name, u.username
     FROM uc_orders o
     JOIN uc_packages p ON o.package_id = p.id
     JOIN users u ON o.user_id = u.telegram_id
     WHERE o.status = 'paid'
     ORDER BY o.created_at ASC
     LIMIT 20`,
  );

  const backKb = new InlineKeyboard()
    .text("📥 Jadval (CSV) yuklash", "admin_export")
    .row()
    .text("🔙 Admin panel", "admin_panel")
    .text("🏠 Bosh menyu", "home");

  if (!rows.length) {
    return ctx
      .editMessageText(
        "✅ <b>Hozircha UC tushirilishi kerak bo‘lgan buyurtma yo‘q.</b>",
        { parse_mode: "HTML", reply_markup: backKb },
      )
      .catch(() => {});
  }

  await ctx.reply(
    `⏳ <b>UC tushirish kerak bo‘lgan buyurtmalar (${rows.length} ta):</b>\n<i>PUBG ID ustiga bitta bossangiz nusxalanadi.</i>`,
    { parse_mode: "HTML" },
  );

  for (const o of rows) {
    await ctx.reply(formatOrderCard(o), {
      parse_mode: "HTML",
      reply_markup: orderActionKb(o),
    });
  }

  await ctx.reply("Admin panelga qaytish:", { reply_markup: backKb });
});

// Jadval (CSV) eksport — Excel / Google Sheets da ochish uchun
bot.callbackQuery("admin_export", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  await ctx.answerCallbackQuery("Jadval tayyorlanmoqda...");

  const { rows } = await pool.query(
    `SELECT o.id, o.created_at, o.status, p.uc_amount, o.pubg_id, o.nickname,
            o.amount_uzs, o.profit_uzs, o.user_id, u.full_name, u.username
     FROM uc_orders o
     JOIN uc_packages p ON o.package_id = p.id
     JOIN users u ON o.user_id = u.telegram_id
     ORDER BY o.id DESC
     LIMIT 500`,
  );

  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = [
    "Buyurtma ID",
    "Sana",
    "Holat",
    "UC",
    "PUBG ID",
    "Nickname",
    "Summa (UZS)",
    "Foyda (UZS)",
    "Telegram ID",
    "Mijoz",
    "Username",
  ].join(",");

  const lines = rows.map((r) =>
    [
      r.id,
      new Date(r.created_at).toLocaleString("ru-RU", {
        timeZone: "Asia/Tashkent",
      }),
      r.status,
      r.uc_amount,
      r.pubg_id,
      r.nickname || "",
      r.amount_uzs,
      r.profit_uzs,
      r.user_id,
      r.full_name || "",
      r.username ? `@${r.username}` : "",
    ]
      .map(esc)
      .join(","),
  );

  // UTF-8 BOM (Excel da o'zbek/kirill harflar buzilmasligi uchun)
  const csvBuffer = Buffer.from(
    "\uFEFF" + [header, ...lines].join("\n"),
    "utf8",
  );
  await ctx.replyWithDocument(
    new InputFile(csvBuffer, `pubg_buyurtmalar_${Date.now()}.csv`),
    {
      caption: `📥 <b>Barcha buyurtmalar jadvali</b> (${rows.length} ta)\nExcel yoki Google Sheets’da bemalol ochishingiz mumkin.`,
      parse_mode: "HTML",
    },
  );
});

// Buyurtma qidirish (Buyurtma ID, PUBG ID yoki Nickname)
bot.callbackQuery("admin_search", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  adminSearchWait.add(ctx.from.id);
  await ctx.answerCallbackQuery();
  await ctx.reply(
    "🔎 <b>Qidirish uchun quyidagilardan birini yozib yuboring:</b>\n" +
      "• Buyurtma raqami (masalan: <code>12</code>)\n" +
      "• PUBG ID (masalan: <code>5123456789</code>)\n" +
      "• Nickname (masalan: <code>ProPlayer</code>)\n\n" +
      "Bekor qilish uchun /admin bosing.",
    { parse_mode: "HTML" },
  );
});

bot.on("message:text", async (ctx, next) => {
  if (!isAdmin(ctx.from.id) || !adminSearchWait.has(ctx.from.id)) return next();
  const q = ctx.message.text.trim();
  if (q.startsWith("/")) {
    adminSearchWait.delete(ctx.from.id);
    return next();
  }
  adminSearchWait.delete(ctx.from.id);

  const { rows } = await pool.query(
    `SELECT o.*, p.uc_amount, u.full_name, u.username
     FROM uc_orders o
     JOIN uc_packages p ON o.package_id = p.id
     JOIN users u ON o.user_id = u.telegram_id
     WHERE o.id::text = $1
        OR o.pubg_id ILIKE $2
        OR COALESCE(o.nickname, '') ILIKE $2
     ORDER BY o.id DESC
     LIMIT 10`,
    [q, `%${q}%`],
  );

  const backKb = new InlineKeyboard()
    .text("🔎 Yana qidirish", "admin_search")
    .text("🔙 Admin panel", "admin_panel");

  if (!rows.length) {
    return ctx.reply(`❌ "<b>${q}</b>" bo‘yicha buyurtma topilmadi.`, {
      parse_mode: "HTML",
      reply_markup: backKb,
    });
  }

  for (const o of rows) {
    await ctx.reply(formatOrderCard(o), {
      parse_mode: "HTML",
      reply_markup: orderActionKb(o),
    });
  }
  await ctx.reply(`Topildi: ${rows.length} ta buyurtma.`, {
    reply_markup: backKb,
  });
});

// Tugmalar: Tasdiqlash (UC tashlandi), Qo'lda to'lovni tasdiqlash, Bekor qilish
bot.callbackQuery(/^uc_done:(\d+)$/, async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  const { rows } = await pool.query(
    `UPDATE uc_orders SET status='completed' WHERE id=$1 AND status='paid' RETURNING *`,
    [ctx.match[1]],
  );
  if (rows[0]) {
    await notify(
      rows[0].user_id,
      `✅ Buyurtma #${rows[0].id}: UC yuborildi!\nPUBG ID: <code>${rows[0].pubg_id}</code>${rows[0].nickname ? `\nNickname: <b>${rows[0].nickname}</b>` : ""}`,
      { parse_mode: "HTML" },
    );
  }
  await ctx.answerCallbackQuery(
    rows[0] ? "✅ Tasdiqlandi" : "Allaqachon bajarilgan",
  );
  await ctx.editMessageReplyMarkup().catch(() => {});
});

bot.callbackQuery(/^uc_approve:(\d+)$/, async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  const { rows } = await pool.query(
    `UPDATE uc_orders SET status='paid' WHERE id=$1 AND status='pending' RETURNING *`,
    [ctx.match[1]],
  );
  if (rows[0]) {
    await notify(
      rows[0].user_id,
      `✅ Buyurtma #${rows[0].id}: To‘lovingiz tasdiqlandi! UC tez orada tushiriladi.`,
      { parse_mode: "HTML" },
    );
    await ctx.answerCallbackQuery("💰 To‘lov tasdiqlandi");
    await ctx
      .editMessageReplyMarkup({
        reply_markup: new InlineKeyboard()
          .text("✅ UC tashlandi", `uc_done:${rows[0].id}`)
          .text("❌ Bekor qilish", `uc_cancel:${rows[0].id}`),
      })
      .catch(() => {});
  } else {
    await ctx.answerCallbackQuery("Allaqachon o‘zgartirilgan");
  }
});

bot.callbackQuery(/^uc_cancel:(\d+)$/, async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery("Ruxsat yo'q");
  const { rows } = await pool.query(
    `UPDATE uc_orders SET status='cancelled' WHERE id=$1 AND status IN ('pending','paid') RETURNING *`,
    [ctx.match[1]],
  );
  if (rows[0]) {
    await notify(
      rows[0].user_id,
      `❌ Buyurtma #${rows[0].id} bekor qilindi. Savol bo‘lsa adminga yozing.`,
    );
  }
  await ctx.answerCallbackQuery(
    rows[0] ? "❌ Bekor qilindi" : "Allaqachon bajarilgan",
  );
  await ctx.editMessageReplyMarkup().catch(() => {});
});

bot.callbackQuery("home", async (ctx) => {
  adminSearchWait.delete(ctx.from.id);
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText(mainMenuText(ctx.from.first_name), {
      parse_mode: "HTML",
      reply_markup: mainMenuKb(ctx.from.id),
    })
    .catch(() =>
      ctx.reply(mainMenuText(ctx.from.first_name), {
        parse_mode: "HTML",
        reply_markup: mainMenuKb(ctx.from.id),
      }),
    );
});

bot.callbackQuery("accounts", async (ctx) => {
  await ctx.answerCallbackQuery();
  const { rows } = await pool.query(
    `SELECT price_uzs FROM accounts
     WHERE status = 'available' AND price_uzs IS NOT NULL`,
  );

  const backHomeKb = new InlineKeyboard().text("🏠 Bosh menyu", "home");
  if (!rows.length) {
    return ctx
      .editMessageText(
        "😔 Hozircha sotuvda akkaunt yo‘q. Keyinroq qaytib keling.",
        { reply_markup: backHomeKb },
      )
      .catch(() => {});
  }

  const prices = rows.map((r) => Number(r.price_uzs));
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const dynamicRanges = buildDynamicRanges(prices);

  const kb = new InlineKeyboard();
  let addedInRow = 0;
  for (const r of dynamicRanges) {
    kb.text(`${r.label} (${r.count})`, `budget:${r.min}:${r.max}`);
    addedInRow++;
    if (addedInRow % 2 === 0) kb.row();
  }
  if (addedInRow % 2 !== 0) kb.row();
  kb.text(`📋 Barchasini ko‘rish (${prices.length} ta)`, "budget:0:999999999");
  kb.row().text("🏠 Bosh menyu", "home");

  await ctx
    .editMessageText(
      `💰 <b>Byudjetingizni tanlang:</b>\n` +
        `📉 Eng arzon: <b>${som(minPrice)}</b>\n` +
        `📈 Eng qimmat: <b>${som(maxPrice)}</b>\n` +
        `<i>Faqat hozir sotuvda bor narxlar asosida filtrlangan.</i>`,
      { parse_mode: "HTML", reply_markup: kb },
    )
    .catch(() => {});
});

bot.callbackQuery(/^budget:(\d+):(\d+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const min = Number(ctx.match[1]);
  const max = Number(ctx.match[2]);

  const { rows } = await pool.query(
    `SELECT * FROM accounts
     WHERE status = 'available'
       AND price_uzs IS NOT NULL
       AND price_uzs >= $1
       AND price_uzs <= $2
     ORDER BY price_uzs ASC
     LIMIT 10`,
    [min, max],
  );

  const backKb = new InlineKeyboard()
    .text("🔙 Boshqa narx tanlash", "accounts")
    .row()
    .text("🏠 Bosh menyu", "home");

  if (!rows.length) {
    return ctx
      .editMessageText(
        `Bu narx oralig‘ida (${som(min)} – ${max >= 999999999 ? "cheksiz" : som(max)}) hozircha sotuvda akkaunt yo‘q.`,
        { reply_markup: backKb },
      )
      .catch(() => {});
  }

  const text = rows
    .map(
      (account, index) =>
        `${index + 1}. <b>${som(account.price_uzs)}</b>\n${account.description || "PUBG akkaunti"}`,
    )
    .join("\n\n");

  await ctx
    .editMessageText(`Bu narx oralig‘idagi akkauntlar:\n\n${text}`, {
      parse_mode: "HTML",
      reply_markup: backKb,
    })
    .catch(() => {});
});
