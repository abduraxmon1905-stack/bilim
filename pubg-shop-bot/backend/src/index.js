require("dotenv").config();
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { Bot, InlineKeyboard, InputFile } = require("grammy");
const { pool, initDB } = require("./db");
const { extractAmount, generateUniqueAmount } = require("./payment");

const bot = new Bot(process.env.BOT_TOKEN);
const CHANNEL_ID = Number(process.env.CHANNEL_ID);
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter(Boolean);

const isAdmin = (id) => ADMIN_IDS.includes(Number(id));
const som = (n) => `${Number(n || 0).toLocaleString("ru-RU")} so'm`;

// Admin qidiruv rejimi (userId -> true)
const adminSearchWait = new Set();

function extractAccountPrice(text) {
  if (!text) return null;
  const clean = text.replace(/[‘’ʻʼ`]/g, "'");
  const narxMatch = clean.match(/narxi\s*[:\-]?\s*([^\n]+)/i);
  const target = narxMatch ? narxMatch[1] : clean;
  const pLower = target.toLowerCase().replace(/\s+/g, "");
  const numMatch = pLower.match(/(\d+(?:[.,]\d+)?)/);
  if (!numMatch) return null;

  if (/mln|million/i.test(pLower)) {
    return Math.round(parseFloat(numMatch[1].replace(",", ".")) * 1_000_000);
  }
  if (/ming|k\b|k$/i.test(pLower)) {
    return Math.round(parseFloat(numMatch[1].replace(",", ".")) * 1_000);
  }

  const fullMatch = target.match(/(\d[\d .,]*)[\s]*(?:so'?m|uzs|сум)?/i);
  if (fullMatch) {
    const val = Number(fullMatch[1].replace(/\D/g, ""));
    if (val >= 10_000) return val;
  }
  return null;
}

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

  await ctx.reply(
    `🔎 Topilgan akkauntlar: <b>${rows.length} ta</b> (${som(min)} – ${max >= 999999999 ? "cheksiz" : som(max)}):`,
    { parse_mode: "HTML" },
  );

  for (const a of rows) {
    try {
      await ctx.api.copyMessage(ctx.chat.id, a.channel_id, a.message_id);
    } catch (e) {
      console.error("[COPY]", a.message_id, e.message);
    }
  }

  await ctx.reply("Yana boshqa narxda qidirishni xohlaysizmi?", {
    reply_markup: backKb,
  });
});

bot.on(["channel_post", "edited_channel_post"], async (ctx) => {
  const post = ctx.msg;
  if (post.chat.id !== CHANNEL_ID) return;
  const text = post.text || post.caption || "";
  if (!text) return;

  const lower = text.toLowerCase();
  const isAccountPost =
    lower.includes("akkaunt") ||
    lower.includes("akaunt") ||
    lower.includes("global") ||
    lower.includes("lvl") ||
    lower.includes("narxi") ||
    lower.includes("sotildi");

  if (!isAccountPost) return;

  const price = extractAccountPrice(text);
  const status = /sotildi|продано/i.test(text) ? "sold" : "available";

  await pool.query(
    `INSERT INTO accounts (channel_id, message_id, description, price_uzs, status) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (channel_id, message_id) DO UPDATE SET description=$3, price_uzs=$4, status=$5`,
    [post.chat.id, post.message_id, text, price, status],
  );
  console.log(
    `[CHANNEL] Post #${post.message_id} saqlandi: narx=${price}, status=${status}`,
  );
});

bot.catch((e) => console.error("[BOT]", e.error));

const app = express();
app.use(cors({ origin: process.env.WEBAPP_URL?.replace(/\/$/, "") }));
app.use(express.json());
app.use(express.text());
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error("[API]", e);
    res
      .status(500)
      .json({ error: "Server xatosi. Birozdan so'ng qayta urining." });
  });

function auth(req, res, next) {
  const p = new URLSearchParams(req.headers["x-init-data"] || "");
  const hash = p.get("hash");
  p.delete("hash");
  const data = [...p]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const key = crypto
    .createHmac("sha256", "WebAppData")
    .update(process.env.BOT_TOKEN)
    .digest();
  const good = crypto.createHmac("sha256", key).update(data).digest("hex");
  if (hash !== good || Date.now() / 1000 - Number(p.get("auth_date")) > 86400)
    return res
      .status(401)
      .json({ error: "Ilovani Telegram bot ichidan qayta oching." });
  req.user = JSON.parse(p.get("user"));
  next();
}

app.get("/", (req, res) => res.send("OK"));

app.get(
  "/api/uc-packages",
  wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, uc_amount, price_uzs FROM uc_packages WHERE is_active ORDER BY uc_amount`,
    );
    res.json(rows);
  }),
);

app.post(
  "/api/check-id",
  wrap(async (req, res) => {
    const { game, userId, zoneId } = req.body || {};
    const cleanId = String(userId || "").trim();

    if (!cleanId || !/^\d{5,15}$/.test(cleanId)) {
      return res.status(400).json({ error: "Noto'g'ri ID formati" });
    }

    try {
      if (game === "mlbb") {
        if (!zoneId || !/^\d{3,6}$/.test(String(zoneId))) {
          return res
            .status(400)
            .json({ error: "Zone ID 3–6 ta raqam bo'lishi kerak" });
        }
        const r = await fetch(
          `https://api.isan.eu.org/nickname/ml?id=${encodeURIComponent(cleanId)}&zone=${encodeURIComponent(zoneId)}`,
          { signal: AbortSignal.timeout(6000) },
        );
        const data = await r.json().catch(() => null);
        if (data?.success && data?.name) {
          return res.json({ found: true, nickname: data.name });
        }
        return res.json({ found: false, nickname: null });
      }

      if (game === "pubg") {
        try {
          const r = await fetch(
            `https://api.isan.eu.org/nickname/pubgm?id=${encodeURIComponent(cleanId)}`,
            { signal: AbortSignal.timeout(5000) },
          );
          const data = await r.json().catch(() => null);
          if (data?.success && data?.name) {
            return res.json({ found: true, nickname: data.name });
          }
        } catch (_) {}

        if (process.env.PUBG_CHECK_API_URL) {
          try {
            const r2 = await fetch(
              `${process.env.PUBG_CHECK_API_URL}${encodeURIComponent(cleanId)}`,
              { signal: AbortSignal.timeout(5000) },
            );
            const data2 = await r2.json().catch(() => null);
            const nick =
              data2?.nickname || data2?.name || data2?.result?.nickname;
            if (nick) {
              return res.json({ found: true, nickname: nick });
            }
          } catch (_) {}
        }
        return res.json({ found: false, nickname: null });
      }

      return res.json({ found: false, nickname: null });
    } catch (e) {
      console.error("[CHECK_ID]", e.message);
      return res.json({ found: false, nickname: null });
    }
  }),
);

app.post(
  "/api/create-order",
  auth,
  wrap(async (req, res) => {
    const { packageId, pubgId, nickname } = req.body || {};
    const cleanId = String(pubgId || "").trim();
    const cleanNick = String(nickname || "")
      .trim()
      .slice(0, 80);

    if (!Number.isInteger(packageId) || !/^\d{5,15}$/.test(cleanId)) {
      return res
        .status(400)
        .json({ error: "PUBG ID 5–15 ta raqam bo'lishi kerak." });
    }

    await saveUser(req.user);
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(1)");
      const pkg = (
        await db.query("SELECT * FROM uc_packages WHERE id=$1 AND is_active", [
          packageId,
        ])
      ).rows[0];
      if (!pkg) {
        await db.query("ROLLBACK");
        return res.status(404).json({ error: "Paket topilmadi." });
      }
      const amount = await generateUniqueAmount(db, pkg.price_uzs);
      const { rows } = await db.query(
        `INSERT INTO uc_orders (user_id, package_id, pubg_id, nickname, base_price, amount_uzs, profit_uzs)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [
          req.user.id,
          pkg.id,
          cleanId,
          cleanNick || null,
          pkg.price_uzs,
          amount,
          amount - pkg.midasbuy_cost,
        ],
      );
      await db.query("COMMIT");
      res.json({
        orderId: rows[0].id,
        amountUzs: amount,
        cardNumber: process.env.PAYMENT_CARD,
        cardOwner: process.env.PAYMENT_CARD_OWNER,
        expiresAt: Date.now() + 20 * 60000,
      });
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    } finally {
      db.release();
    }
  }),
);

app.get(
  "/api/order/:id",
  auth,
  wrap(async (req, res) => {
    const { rows } = await pool.query(
      "SELECT status FROM uc_orders WHERE id=$1 AND user_id=$2",
      [Number(req.params.id) || 0, req.user.id],
    );
    res.json({ status: rows[0]?.status });
  }),
);

app.post(
  "/api/payment-webhook",
  wrap(async (req, res) => {
    const secret = process.env.WEBHOOK_SECRET;
    if (!secret || req.headers["x-webhook-secret"] !== secret)
      return res.status(401).json({ error: "Ruxsat yo'q" });

    const amount = extractAmount(
      typeof req.body === "string" ? req.body : req.body?.text,
    );
    if (!amount) return res.json({ ok: false, reason: "Summa topilmadi" });

    const order = (
      await pool.query(
        `UPDATE uc_orders o
         SET status = 'paid'
         FROM uc_packages p, users u
         WHERE o.package_id = p.id
           AND o.user_id = u.telegram_id
           AND o.amount_uzs = $1
           AND o.status = 'pending'
           AND o.created_at >= NOW() - INTERVAL '20 minutes'
         RETURNING o.*, p.uc_amount, u.full_name, u.username`,
        [amount],
      )
    ).rows[0];

    if (!order) {
      for (const id of ADMIN_IDS)
        await notify(
          id,
          `⚠️ <b>Noma'lum to'lov tushdi!</b>\nSumma: <b>${som(amount)}</b>\n<i>20 daqiqa ichida mos buyurtma topilmadi. Qo'lda tekshiring.</i>`,
          { parse_mode: "HTML" },
        );
      return res.json({ ok: true, matched: false });
    }

    await notify(
      order.user_id,
      `✅ <b>To'lovingiz qabul qilindi!</b>\n` +
        `Buyurtma: #${order.id}\n` +
        `Paket: <b>${order.uc_amount} UC</b>\n` +
        `PUBG ID: <code>${order.pubg_id}</code>\n` +
        `Nickname: <b>${order.nickname || "kiritilmagan"}</b>\n` +
        `Summa: <b>${som(amount)}</b>\n\n` +
        `UC tez orada akkauntingizga tushiriladi.`,
      { parse_mode: "HTML" },
    );

    const buyerTag = order.username
      ? `@${order.username}`
      : `<a href="tg://user?id=${order.user_id}">${order.full_name || "Mijoz"}</a>`;
    const adminText =
      `💰 <b>Yangi to'langan buyurtma #${order.id}</b>\n\n` +
      `👤 Mijoz: ${buyerTag} (<code>${order.user_id}</code>)\n` +
      `💎 Paket: <b>${order.uc_amount} UC</b>\n` +
      `🎮 PUBG ID: <code>${order.pubg_id}</code> <i>(bosib nusxalang)</i>\n` +
      `🏷 Nickname: <b>${order.nickname || "—"}</b>\n` +
      `💵 To'lov: <b>${som(amount)}</b>\n` +
      `📈 Sof foyda: <b>${som(order.profit_uzs)}</b>`;

    for (const id of ADMIN_IDS)
      await notify(id, adminText, {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text("✅ UC tashlandi", `uc_done:${order.id}`)
          .text("❌ Bekor qilish", `uc_cancel:${order.id}`),
      });

    res.json({ ok: true, matched: true, orderId: order.id });
  }),
);

initDB()
  .then(async () => {
    if (process.env.WEBAPP_URL) {
      await bot.api
        .setChatMenuButton({
          menu_button: {
            type: "web_app",
            text: "💎 Do‘kon",
            web_app: { url: process.env.WEBAPP_URL },
          },
        })
        .catch((e) => console.error("[MENU_BUTTON]", e.message));
    }

    app.listen(process.env.PORT || 3000, () =>
      console.log("Server ishga tushdi"),
    );
    bot.start();
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
