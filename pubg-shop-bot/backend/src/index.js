require("dotenv").config();
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { Bot, InlineKeyboard } = require("grammy");
const { pool, initDB } = require("./db");
const { extractAmount, generateUniqueAmount } = require("./payment");

const bot = new Bot(process.env.BOT_TOKEN);
const CHANNEL_ID = Number(process.env.CHANNEL_ID);
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map(Number)
  .filter(Boolean);

const som = (n) => `${Number(n).toLocaleString("ru-RU")} so'm`;

// Kanal postidan narxni aniq ajratib olish (600ming, 1.2 mln, 600 000 so'm, 600k)
function extractAccountPrice(text) {
  if (!text) return null;
  const clean = text.replace(/[‘’ʻʼ`]/g, "'");

  // 1-usul: "Narxi: 600ming" / "Narxi: 1.5 mln" / "Narxi: 600 000"
  const narxMatch = clean.match(/narxi\s*[:\-]?\s*([^\n]+)/i);
  const target = narxMatch ? narxMatch[1] : clean;

  const pLower = target.toLowerCase().replace(/\s+/g, "");
  const numMatch = pLower.match(/(\d+(?:[.,]\d+)?)/);
  if (!numMatch) return null;

  // "600ming", "600k", "1.2mln", "1,5million"
  if (/mln|million/i.test(pLower)) {
    return Math.round(parseFloat(numMatch[1].replace(",", ".")) * 1_000_000);
  }
  if (/ming|k\b|k$/i.test(pLower)) {
    return Math.round(parseFloat(numMatch[1].replace(",", ".")) * 1_000);
  }

  // "600 000 so'm" / "600,000 uzs"
  const fullMatch = target.match(/(\d[\d .,]*)[\s]*(?:so'?m|uzs|сум)?/i);
  if (fullMatch) {
    const val = Number(fullMatch[1].replace(/\D/g, ""));
    if (val >= 10_000) return val;
  }

  return null;
}

// Dinamik narx oraliqlarini eng kam (min) va eng ko'p (max) narxga qarab yasash
function buildDynamicRanges(prices) {
  if (!prices.length) return [];
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);

  // Hamma akkaunt bir xil narxda yoki 1 ta bo'lsa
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

  // 4 ta teng oraliq (10 mingga yaxlitlangan)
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

// Bosh menyu klaviaturasi (qayta ishlatish uchun)
const mainMenuKb = () =>
  new InlineKeyboard()
    .webApp("💎 UC / Olmos sotib olish", process.env.WEBAPP_URL)
    .row()
    .text("🎮 PUBG akkauntlar", "accounts");

const mainMenuText = (name) =>
  `Salom, ${name}! 👋\nPastdagi <b>💎 Do‘kon</b> tugmasi orqali UC va Olmos sotib oling yoki sotuvdagi akkauntlarni ko‘ring.`;

bot.command("start", async (ctx) => {
  await saveUser(ctx.from);
  await ctx.reply(mainMenuText(ctx.from.first_name), {
    parse_mode: "HTML",
    reply_markup: mainMenuKb(),
  });
});

// Bosh menyuga qaytish (Orqaga)
bot.callbackQuery("home", async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx
    .editMessageText(mainMenuText(ctx.from.first_name), {
      parse_mode: "HTML",
      reply_markup: mainMenuKb(),
    })
    .catch(() =>
      ctx.reply(mainMenuText(ctx.from.first_name), {
        parse_mode: "HTML",
        reply_markup: mainMenuKb(),
      }),
    );
});

// 1. Dinamik byudjet tanlash menyusi (eng kam va eng ko'p narx asosida)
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
      {
        parse_mode: "HTML",
        reply_markup: kb,
      },
    )
    .catch(() => {});
});

// 2. Tanlangan byudjet bo'yicha akkauntlarni (video va rasmlari bilan) yuborish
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

  // Kanaldan postni xuddi o'zidek (video, rasm, matn) ko'chirib yuborish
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

// Kanal sinxronizatsiyasi (yangi va tahrirlangan postlar)
bot.on(["channel_post", "edited_channel_post"], async (ctx) => {
  const post = ctx.msg;
  if (post.chat.id !== CHANNEL_ID) return;
  const text = post.text || post.caption || "";
  if (!text) return;

  // PUBG akkaunt postini tekshirish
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

bot.callbackQuery(/^uc_done:(\d+)$/, async (ctx) => {
  if (!ADMIN_IDS.includes(ctx.from.id))
    return ctx.answerCallbackQuery("Ruxsat yo'q");
  const { rows } = await pool.query(
    `UPDATE uc_orders SET status='completed' WHERE id=$1 AND status='paid' RETURNING *`,
    [ctx.match[1]],
  );
  if (rows[0])
    await notify(
      rows[0].user_id,
      `✅ Buyurtma #${rows[0].id}: UC yuborildi (ID: ${rows[0].pubg_id}).`,
    );
  await ctx.answerCallbackQuery(
    rows[0] ? "Tasdiqlandi" : "Allaqachon bajarilgan",
  );
  await ctx.editMessageReplyMarkup().catch(() => {});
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

// Telegram initData imzosini tekshirish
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

// O'yinchi ID orqali Nickname tekshirish (PUBG va MLBB)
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
        // 1-urinish: api.isan.eu.org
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

        // 2-urinish: .env da qo'shimcha PUBG API berilgan bo'lsa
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
    const { packageId, pubgId } = req.body || {};
    if (!Number.isInteger(packageId) || !/^\d{5,15}$/.test(pubgId || ""))
      return res
        .status(400)
        .json({ error: "PUBG ID 5–15 ta raqam bo'lishi kerak." });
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
        `INSERT INTO uc_orders (user_id, package_id, pubg_id, base_price, amount_uzs, profit_uzs)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [
          req.user.id,
          pkg.id,
          pubgId,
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

// MacroDroid
app.post(
  "/api/payment-webhook",
  wrap(async (req, res) => {
    const secret = process.env.WEBHOOK_SECRET;
    if (!secret || req.headers["x-webhook-secret"] !== secret)
      return res.status(401).json({ error: "Ruxsat yo'q" });
    const amount = extractAmount(
      typeof req.body === "string" ? req.body : req.body?.text,
    );
    if (!amount) return res.json({ ok: false });
    const order = (
      await pool.query(
        `UPDATE uc_orders SET status='paid' WHERE amount_uzs=$1 AND status='pending'
         AND created_at >= NOW() - INTERVAL '20 minutes' RETURNING *`,
        [amount],
      )
    ).rows[0];
    if (!order) {
      for (const id of ADMIN_IDS)
        await notify(
          id,
          `⚠️ ${som(amount)} tushdi, mos buyurtma topilmadi. Qo'lda tekshiring.`,
        );
      return res.json({ ok: true, matched: false });
    }
    await notify(
      order.user_id,
      `✅ ${som(amount)} to'lovingiz tasdiqlandi. UC tez orada tushiriladi.`,
    );
    for (const id of ADMIN_IDS)
      await notify(
        id,
        `💰 Buyurtma #${order.id}\nPUBG ID: ${order.pubg_id}\nSumma: ${som(amount)}\nFoyda: ${som(order.profit_uzs)}`,
        {
          reply_markup: new InlineKeyboard().text(
            "✅ UC tashlandi",
            `uc_done:${order.id}`,
          ),
        },
      );
    res.json({ ok: true, matched: true });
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
