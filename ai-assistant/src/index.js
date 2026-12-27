require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { Bot, InlineKeyboard } = require("grammy");
const { pool, initDB } = require("./db");

const bot = new Bot(process.env.BOT_TOKEN);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter(Boolean);

const isAdmin = (id) => ADMIN_IDS.includes(Number(id));

// knowledge.md ni o'qish
const knowledgePath = path.join(__dirname, "..", "knowledge.md");
const getBaseKnowledge = () => {
  try {
    return fs.readFileSync(knowledgePath, "utf8");
  } catch {
    return "Abdurahmon Anvarov — OXU universiteti talabasi, Frontend dasturchi. Tel: +998936664645";
  }
};

// Linklarsiz, chiroyli ikonka tugmalar
const socialKeyboard = () =>
  new InlineKeyboard()
    .url("💼 LinkedIn", "https://www.linkedin.com/in/abduraxmonanvarov/")
    .url("🐙 GitHub", "https://github.com/abdurahmonanvarov")
    .row()
    .url("📸 Instagram", "https://www.instagram.com/anvarov1abduraxmon/")
    .url(
      "📘 Facebook",
      "https://www.facebook.com/profile.php?id=61597406420300",
    )
    .row()
    .url("✖️ X", "https://x.com/DouSolo82079")
    .text("📞 Telefon raqam", "show_phone");

// Baza ichidagi admin qo'shgan loyiha va ma'lumotlarni olish
async function getDynamicNotes() {
  const { rows } = await pool.query(
    `SELECT id, content FROM ai_notes ORDER BY id ASC`,
  );
  if (!rows.length) return "Hozircha qo'shimcha loyihalar kiritilmagan.";
  return rows.map((r) => `- ${r.content}`).join("\n");
}

// Gemini API ga so'rov yuborish
async function askGemini(userId, userText) {
  const baseInfo = getBaseKnowledge();
  const dynamicNotes = await getDynamicNotes();

  const systemPrompt =
    `Sen Abdurahmon Anvarovning shaxsiy AI assistentisan.\n\n` +
    `Asosiy ma'lumotlar:\n${baseInfo}\n\n` +
    `Admin qo'shgan loyihalar va qo'shimcha ma'lumotlar:\n${dynamicNotes}\n\n` +
    `Muhim qoida: Javobda uzun URL/linklarni yozma, foydalanuvchi bog'lanmoqchi bo'lsa pastdagi ikonka tugmalardan foydalanishini ayt.`;

  // Oxirgi 8 ta xabarni tarix sifatida olish
  const { rows: history } = await pool.query(
    `SELECT role, text FROM ai_messages WHERE user_id = $1 ORDER BY id DESC LIMIT 8`,
    [userId],
  );
  const contents = history.reverse().map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.text }],
  }));

  contents.push({ role: "user", parts: [{ text: userText }] });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    console.error("[GEMINI_ERR]", data);
    throw new Error(data.error?.message || "AI javob bera olmadi");
  }

  return (
    data?.candidates?.[0]?.content?.parts?.[0]?.text ||
    "Kechirasiz, javob tayyorlashda xatolik bo‘ldi."
  );
}

// /start buyrug'i
bot.command("start", async (ctx) => {
  await ctx.reply(
    `Assalomu alaykum! 👋\n\n` +
      `Men <b>Abdurahmon Anvarov</b>ning shaxsiy AI assistentiman.\n` +
      `🎓 OXU universiteti talabasi | 💻 Frontend dasturchi\n\n` +
      `Menga istalgan savolingizni yozishingiz yoki pastdagi tugmalar orqali bog‘lanishingiz mumkin:`,
    {
      parse_mode: "HTML",
      reply_markup: socialKeyboard(),
    },
  );
});

// Telefon raqamni ko'rsatish (bosib nusxalash uchun)
bot.callbackQuery("show_phone", async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.reply(
    `📞 <b>Telefon raqam:</b> <code>+998936664645</code>\n<i>(Ustiga bitta bossangiz nusxalanadi)</i>`,
    { parse_mode: "HTML" },
  );
});

// ADMIN: Yangi loyiha / ma'lumot qo'shish
bot.command("qosh", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const text = ctx.match?.trim();
  if (!text) {
    return ctx.reply(
      "Misol: <code>/qosh Mimo — Next.js va Firebase da yozilgan web ilova</code>",
      { parse_mode: "HTML" },
    );
  }
  const { rows } = await pool.query(
    `INSERT INTO ai_notes (content) VALUES ($1) RETURNING id`,
    [text],
  );
  await ctx.reply(
    `✅ Saqlandi! (ID: #${rows[0].id})\nEndi AI bu ma’lumotni biladi.`,
  );
});

// ADMIN: Saqlangan loyihalar ro'yxati
bot.command("royxat", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const { rows } = await pool.query(
    `SELECT id, content FROM ai_notes ORDER BY id ASC`,
  );
  if (!rows.length) return ctx.reply("📭 Hozircha loyihalar qo‘shilmagan.");
  const list = rows.map((r) => `<b>#${r.id}</b> — ${r.content}`).join("\n\n");
  await ctx.reply(`📋 <b>Saqlangan ma’lumotlar:</b>\n\n${list}`, {
    parse_mode: "HTML",
  });
});

// ADMIN: Loyihani o'chirish
bot.command("ochir", async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const id = Number(ctx.match?.trim());
  if (!id)
    return ctx.reply("Misol: <code>/ochir 1</code>", { parse_mode: "HTML" });
  const { rowCount } = await pool.query(`DELETE FROM ai_notes WHERE id = $1`, [
    id,
  ]);
  await ctx.reply(rowCount ? `🗑 #${id} o‘chirildi.` : `❌ #${id} topilmadi.`);
});

// Oddiy xabarlarga AI javobi
bot.on("message:text", async (ctx) => {
  const userText = ctx.message.text.trim();
  if (userText.startsWith("/")) return;

  await ctx.replyWithChatAction("typing");
  try {
    const reply = await askGemini(ctx.from.id, userText);

    await pool.query(
      `INSERT INTO ai_messages (user_id, role, text) VALUES ($1,'user',$2), ($1,'assistant',$3)`,
      [ctx.from.id, userText, reply],
    );

    const lower = userText.toLowerCase();
    const wantsContact =
      /bog'lan|boglan|aloqa|raqam|nomer|tel|instagram|github|linkedin|facebook|tarmoq|x\.com/.test(
        lower,
      );

    await ctx.reply(reply, {
      reply_markup: wantsContact ? socialKeyboard() : undefined,
    });
  } catch (e) {
    console.error("[AI_BOT]", e.message);
    await ctx.reply(
      "Biromdan so‘ng qayta urinib ko‘ring, kichik xatolik yuz berdi.",
    );
  }
});

initDB()
  .then(() => {
    console.log("🚀 [AI-ASSISTANT] ishga tushdi!");
    bot.start();
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
