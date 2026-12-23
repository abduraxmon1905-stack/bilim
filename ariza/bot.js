const fs = require("fs");
const path = require("path");
const http = require("http");
const { Bot, Keyboard, InlineKeyboard } = require("grammy");

// ================= SOZLAMALAR =================
const BOT_TOKEN =
  process.env.BOT_TOKEN || "9263791491:AAE0DmdeP0yB_eTIol8G_WWEJcqkWThbFb4";

// Adminlarning haqiqiy Telegram ID raqamlarini vergul bilan yozing:
const ADMIN_IDS = [5691120058, 8441650659, 323669044];

// Spamga qarshi tanaffus (soniya)
const SPAM_KUTISH_VAQTI = 30;
// ==============================================

const bot = new Bot(BOT_TOKEN);

// DOIMIY XOTIRA (JSON)
const DB_FILE = path.join(__dirname, "bot_data.json");

let db = {
  xabarlar: {}, // "adminId_msgId": { talabaId, bolim, shikoyatRaqami, holat: "yangi" | "jarayonda" | "hal_qilindi" }
  murojaatlar: {}, // "raqam": { bolim, holat, vaqt }
  foydalanuvchilar: [],
  jamiShikoyatlar: 0,
};

if (fs.existsSync(DB_FILE)) {
  try {
    const yuklangan = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    db = { ...db, ...yuklangan };
  } catch (e) {
    console.error("Bazani o'qishda xatolik:", e.message);
  }
}

function bazaniSaqlash() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (e) {
    console.error("Bazani saqlashda xatolik:", e.message);
  }
}

// O'zbekiston vaqti (UTC+5) bo'yicha kechki/tungi vaqtni tekshirish (22:00 - 08:00)
function tungiVaqtmi() {
  const hozir = new Date();
  const uzbSoat = (hozir.getUTCHours() + 5) % 24;
  return uzbSoat >= 22 || uzbSoat < 8;
}

const foydalanuvchiHolati = new Map();
const adminBroadcastHolati = new Set();
const oxirgiShikoyatVaqti = new Map();

const BOLIMLAR = [
  "📚 O‘quv jarayoni",
  "👨‍🏫 O‘qituvchilar",
  "🏢 Yotoqxona / Sharoitlar",
  "💡 Taklif va g‘oyalar",
  "🚨 Boshqa masala",
];

// Tugmalar
const asosiyTugma = new Keyboard()
  .text("✍️ Anonim shikoyat / taklif yuborish")
  .row()
  .text("ℹ️ Bot haqida ma'lumot")
  .resized();

const bolimlarTugmasi = new Keyboard()
  .text("📚 O‘quv jarayoni")
  .text("👨‍🏫 O‘qituvchilar")
  .row()
  .text("🏢 Yotoqxona / Sharoitlar")
  .text("💡 Taklif va g‘oyalar")
  .row()
  .text("🚨 Boshqa masala")
  .row()
  .text("❌ Bekor qilish")
  .resized();

const bekorQilishTugma = new Keyboard().text("❌ Bekor qilish").resized();

// /start buyrug'i
bot.command("start", async (ctx) => {
  const userId = ctx.from.id;
  foydalanuvchiHolati.delete(userId);
  adminBroadcastHolati.delete(userId);

  if (!ADMIN_IDS.includes(userId) && !db.foydalanuvchilar.includes(userId)) {
    db.foydalanuvchilar.push(userId);
    bazaniSaqlash();
  }

  if (ADMIN_IDS.includes(userId)) {
    await ctx.reply(
      "👨‍💻 **Admin panelga xush kelibsiz!**\n\n" +
        "**Buyruqlar ro‘yxati:**\n" +
        "• Shikoyatga javob berish uchun xabarga **Reply** qiling\n" +
        "• /stats — Umumiy statistika\n" +
        "• /unanswered — Javob berilmagan murojaatlar\n" +
        "• /broadcast — Barcha talabalarga e’lon yuborish",
      { parse_mode: "Markdown" },
    );
  } else {
    await ctx.reply(
      "👋 **Assalomu alaykum!**\n\n" +
        "O‘quv jarayoni, sharoitlar yoki boshqa masalalar bo‘yicha shikoyat va takliflaringizni **100% anonim** tarzda yuborishingiz mumkin.\n\n" +
        "🔒 *Ism-familiyangiz va profilingiz ma’muriyatga mutlaqo ko‘rinmaydi.*",
      { reply_markup: asosiyTugma, parse_mode: "Markdown" },
    );
  }
});

// /stats — Statistika
bot.command("stats", async (ctx) => {
  if (!ADMIN_IDS.includes(ctx.from.id)) return;

  const murojaatlarRoyxati = Object.values(db.murojaatlar);
  const halQilingan = murojaatlarRoyxati.filter(
    (m) => m.holat === "hal_qilindi",
  ).length;
  const jarayonda = murojaatlarRoyxati.filter(
    (m) => m.holat === "jarayonda",
  ).length;
  const yangi = murojaatlarRoyxati.filter((m) => m.holat === "yangi").length;

  await ctx.reply(
    "📊 **Bot statistikasi:**\n\n" +
      `👥 Foydalanuvchi talabalar: **${db.foydalanuvchilar.length} ta**\n` +
      `📩 Jami murojaatlar: **${db.jamiShikoyatlar} ta**\n` +
      `🆕 Yangi (javobsiz): **${yangi} ta**\n` +
      `⏳ Jarayonda: **${jarayonda} ta**\n` +
      `✅ Ko‘rib chiqilgan / javob berilgan: **${halQilingan} ta**`,
    { parse_mode: "Markdown" },
  );
});

// 3. /unanswered — Javob berilmagan murojaatlar ro'yxati
bot.command("unanswered", async (ctx) => {
  if (!ADMIN_IDS.includes(ctx.from.id)) return;

  const javobsizlar = Object.entries(db.murojaatlar).filter(
    ([, m]) => m.holat === "yangi" || m.holat === "jarayonda",
  );

  if (javobsizlar.length === 0) {
    await ctx.reply(
      "🎉 **Ajoyib!** Hozirda javob berilmagan birorta ham murojaat yo‘q.",
      {
        parse_mode: "Markdown",
      },
    );
    return;
  }

  let matn = `📋 **Javob kutilayotgan murojaatlar (${javobsizlar.length} ta):**\n\n`;
  javobsizlar.slice(-20).forEach(([raqam, m]) => {
    const belgi = m.holat === "jarayonda" ? "⏳" : "🆕";
    matn += `${belgi} **#${raqam}** — ${m.bolim} _(${m.vaqt})_\n`;
  });
  matn += "\n_Javob berish uchun chatdagi o‘sha xabarni topib Reply qiling._";

  await ctx.reply(matn, { parse_mode: "Markdown" });
});

// 2. /broadcast — Barcha talabalarga ommaviy e'lon yuborish
bot.command("broadcast", async (ctx) => {
  const userId = ctx.from.id;
  if (!ADMIN_IDS.includes(userId)) return;

  adminBroadcastHolati.add(userId);
  await ctx.reply(
    `📢 **Ommaviy e’lon yuborish rejimi**\n\n` +
      `Hozirda bazada **${db.foydalanuvchilar.length} ta** talaba bor.\n` +
      `Barcha talabalarga yubormoqchi bo‘lgan xabaringizni (matn, rasm yoki video) yozing:\n\n` +
      `_(Bekor qilish uchun /cancel yozing)_`,
    { parse_mode: "Markdown" },
  );
});

bot.command("cancel", async (ctx) => {
  if (ADMIN_IDS.includes(ctx.from.id)) {
    adminBroadcastHolati.delete(ctx.from.id);
    await ctx.reply("❌ Ommaviy e’lon yuborish bekor qilindi.");
  }
});

// 1. INLINE TUGMALARNI QAYTA ISHLASH ("⏳ Jarayonda" / "✅ Ko'rib chiqildi")
bot.on("callback_query:data", async (ctx) => {
  const adminId = ctx.from.id;
  if (!ADMIN_IDS.includes(adminId)) return;

  const [amal, raqam, talabaIdStr] = ctx.callbackQuery.data.split("_");
  const talabaId = Number(talabaIdStr);
  const murojaat = db.murojaatlar[raqam];

  if (!murojaat) {
    await ctx.answerCallbackQuery({
      text: "Murojaat topilmadi",
      show_alert: true,
    });
    return;
  }

  if (amal === "jarayonda") {
    murojaat.holat = "jarayonda";
    bazaniSaqlash();

    try {
      await bot.api.sendMessage(
        talabaId,
        `⏳ **#${raqam}-sonli murojaatingiz holati yangilandi:**\n` +
          "Murojaatingiz mas’ullar tomonidan o‘rganish jarayoniga olindi.",
        { parse_mode: "Markdown" },
      );
    } catch (e) {}

    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard().text(
        "✅ Ko‘rib chiqildi (Yakunlash)",
        `hal_${raqam}_${talabaId}`,
      ),
    });
    await ctx.answerCallbackQuery({
      text: "Talabaga 'Jarayonda' xabari yuborildi!",
    });
  } else if (amal === "hal") {
    murojaat.holat = "hal_qilindi";
    bazaniSaqlash();

    try {
      await bot.api.sendMessage(
        talabaId,
        `✅ **#${raqam}-sonli murojaatingiz ma’muriyat tomonidan ko‘rib chiqildi.**\n` +
          "E’tiboringiz va faolligingiz uchun rahmat!",
        { parse_mode: "Markdown" },
      );
    } catch (e) {}

    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    await ctx.reply(
      `✅ **#${raqam}-sonli murojaat** ko‘rib chiqilgan deb belgilandi.`,
      {
        parse_mode: "Markdown",
      },
    );
    await ctx.answerCallbackQuery({ text: "Murojaat yopildi!" });
  }
});

// Ma'lumot va Bekor qilish
bot.hears("ℹ️ Bot haqida ma'lumot", async (ctx) => {
  await ctx.reply(
    "🛡 **Maxfiylik kafolati:**\n" +
      "Xabaringiz yuborilganda tizim siz haqingizdagi barcha ma’lumotlarni o‘chiradi. " +
      "Ma’muriyat faqat siz tanlagan bo‘lim va yozgan xabaringizni ko‘radi.",
    { parse_mode: "Markdown" },
  );
});

bot.hears("❌ Bekor qilish", async (ctx) => {
  foydalanuvchiHolati.delete(ctx.from.id);
  await ctx.reply("Amal bekor qilindi.", { reply_markup: asosiyTugma });
});

// Shikoyat boshlash
bot.hears("✍️ Anonim shikoyat / taklif yuborish", async (ctx) => {
  const userId = ctx.from.id;
  if (ADMIN_IDS.includes(userId)) return;

  const oxirgiVaqt = oxirgiShikoyatVaqti.get(userId) || 0;
  const otganSoniya = Math.floor((Date.now() - oxirgiVaqt) / 1000);

  if (otganSoniya < SPAM_KUTISH_VAQTI) {
    await ctx.reply(
      `⏳ Iltimos, yangi shikoyat yuborishdan oldin yana **${SPAM_KUTISH_VAQTI - otganSoniya} soniya** kuting.`,
      {
        parse_mode: "Markdown",
      },
    );
    return;
  }

  foydalanuvchiHolati.set(userId, { qadam: "bolim" });
  await ctx.reply("📂 **Shikoyat yoki taklif qaysi bo‘limga tegishli?**", {
    reply_markup: bolimlarTugmasi,
    parse_mode: "Markdown",
  });
});

// Barcha xabarlarni qayta ishlash
bot.on("message", async (ctx) => {
  const userId = ctx.from.id;
  const matn = ctx.message.text;

  // A) ADMINLAR UCHUN
  if (ADMIN_IDS.includes(userId)) {
    // 1. Ommaviy e'lon (/broadcast) yuborish
    if (adminBroadcastHolati.has(userId)) {
      adminBroadcastHolati.delete(userId);
      let yuborildi = 0;
      let bloklagan = 0;

      await ctx.reply("⏳ E’lon talabalarga yuborilmoqda...");

      for (const talabaId of db.foydalanuvchilar) {
        try {
          await bot.api.sendMessage(
            talabaId,
            "📢 **Ma’muriyatdan muhim e’lon:**",
            {
              parse_mode: "Markdown",
            },
          );
          await ctx.copyMessage(talabaId);
          yuborildi++;
        } catch (e) {
          bloklagan++;
        }
      }

      await ctx.reply(
        `✅ **E’lon yuborish yakunlandi!**\n\n` +
          `📨 Yetib bordi: **${yuborildi} ta** talabaga\n` +
          `🚫 Botni bloklaganlar: **${bloklagan} ta**`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    // 2. Shikoyatga Reply (Javob) berish
    if (ctx.message.reply_to_message) {
      const key = `${userId}_${ctx.message.reply_to_message.message_id}`;
      const malumot = db.xabarlar[key];

      if (malumot) {
        try {
          await bot.api.sendMessage(
            malumot.talabaId,
            `🔔 **Ma’muriyatdan #${malumot.shikoyatRaqami}-sonli murojaatingizga javob keldi:**\n` +
              `📂 Bo‘lim: *${malumot.bolim}*\n` +
              "────────────────────",
            { parse_mode: "Markdown" },
          );
          await ctx.copyMessage(malumot.talabaId);
          await ctx.reply("✅ Javobingiz talabaga muvaffaqiyatli yuborildi!", {
            reply_to_message_id: ctx.message.message_id,
          });

          if (db.murojaatlar[malumot.shikoyatRaqami]) {
            db.murojaatlar[malumot.shikoyatRaqami].holat = "hal_qilindi";
          }
          bazaniSaqlash();

          for (const boshqaAdmin of ADMIN_IDS) {
            if (boshqaAdmin !== userId) {
              try {
                await bot.api.sendMessage(
                  boshqaAdmin,
                  `ℹ️ **#${malumot.shikoyatRaqami}-sonli shikoyatga** (${malumot.bolim}) boshqa admin javob berdi.`,
                  { parse_mode: "Markdown" },
                );
              } catch (e) {}
            }
          }
        } catch (err) {
          await ctx.reply(
            "❌ Xatolik: Talaba botni bloklagan bo‘lishi mumkin.",
          );
        }
      } else {
        await ctx.reply("⚠️ Bu xabar egasi topilmadi.");
      }
    } else {
      await ctx.reply(
        "ℹ️ Javob berish uchun kelgan shikoyat xabariga **Reply** qiling.",
        {
          parse_mode: "Markdown",
        },
      );
    }
    return;
  }

  // B) TALABALAR UCHUN
  const holat = foydalanuvchiHolati.get(userId);

  if (holat && holat.qadam === "bolim") {
    if (matn && BOLIMLAR.includes(matn)) {
      foydalanuvchiHolati.set(userId, { qadam: "matn", bolim: matn });
      await ctx.reply(
        `✅ Tanlangan bo‘lim: **${matn}**\n\n` +
          "📝 **Endi shikoyat yoki taklifingizni yozing:**\n" +
          "*(Matn, rasm, video, ovozli xabar yoki hujjat yuborishingiz mumkin)*",
        { reply_markup: bekorQilishTugma, parse_mode: "Markdown" },
      );
    } else {
      await ctx.reply("⚠️ Iltimos, pastdagi tugmalardan birini tanlang:", {
        reply_markup: bolimlarTugmasi,
      });
    }
    return;
  }

  if (holat && holat.qadam === "matn") {
    db.jamiShikoyatlar += 1;
    const raqam = db.jamiShikoyatlar;
    const tanlanganBolim = holat.bolim;
    const hozirgiVaqt = new Date().toLocaleDateString("uz-UZ");
    let yuborildi = false;

    const adminTugmalari = new InlineKeyboard()
      .text("⏳ Jarayonda", `jarayonda_${raqam}_${userId}`)
      .text("✅ Ko‘rib chiqildi", `hal_${raqam}_${userId}`);

    for (const adminId of ADMIN_IDS) {
      try {
        await bot.api.sendMessage(
          adminId,
          `📩 **Yangi anonim murojaat #${raqam}**\n` +
            `📂 Bo‘lim: **${tanlanganBolim}**\n` +
            "────────────────────",
          { parse_mode: "Markdown", reply_markup: adminTugmalari },
        );
        const sentMsg = await ctx.copyMessage(adminId);

        db.xabarlar[`${adminId}_${sentMsg.message_id}`] = {
          talabaId: userId,
          bolim: tanlanganBolim,
          shikoyatRaqami: raqam,
        };
        yuborildi = true;
      } catch (err) {
        console.error(`Admin (${adminId}) xatosi:`, err.message);
      }
    }

    if (yuborildi) {
      db.murojaatlar[raqam] = {
        bolim: tanlanganBolim,
        holat: "yangi",
        vaqt: hozirgiVaqt,
      };
      bazaniSaqlash();
      oxirgiShikoyatVaqti.set(userId, Date.now());

      // 4. KECHKI / TUNGI VAQT XABARNOMASI
      let javobMatni = `✅ **Murojaatingiz (#${raqam}) anonim tarzda yetkazildi!**\n`;
      if (tungiVaqtmi()) {
        javobMatni +=
          "🌙 *Hozir ish vaqti tugaganligi sababli, ma’muriyat murojaatingizni ertaga ertalab ko‘rib chiqadi.*";
      } else {
        javobMatni += "Ma’muriyat javobini shu yerda kuting.";
      }

      await ctx.reply(javobMatni, {
        reply_markup: asosiyTugma,
        parse_mode: "Markdown",
      });
    } else {
      await ctx.reply("⚠️ Texnik xatolik yuz berdi.", {
        reply_markup: asosiyTugma,
      });
    }

    foydalanuvchiHolati.delete(userId);
    return;
  }

  await ctx.reply("Shikoyat yuborish uchun pastdagi tugmadan foydalaning 👇", {
    reply_markup: asosiyTugma,
  });
});

bot.catch((err) => console.error("Botda xatolik:", err));

const PORT = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Bot 24/7 ishlamoqda!");
  })
  .listen(PORT, () => {
    console.log(`Server ${PORT}-portda ishga tushdi`);
  });

bot.start();
