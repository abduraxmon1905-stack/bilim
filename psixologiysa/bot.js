const fs = require("fs");
const path = require("path");
const http = require("http");
const { Bot, Keyboard, InlineKeyboard } = require("grammy");

// ================= SOZLAMALAR =================
// Render.com da Environment Variable sifatida BOT_TOKEN ni kiriting
const BOT_TOKEN =
  process.env.BOT_TOKEN || "9169404886:AAERKCiqmWAoMhLRJTzmQbcu8cfVHDEM7VU";

// Psixologlar (Adminlar)ning Telegram ID raqamlari:
const PSIXOLOG_IDS = [5691120058, 8441650659, 9166864006];

// Spamga qarshi tanaffus (soniya)
const SPAM_KUTISH_VAQTI = 15;
// ==============================================

const bot = new Bot(BOT_TOKEN);

// DOIMIY XOTIRA (JSON)
const DB_FILE = path.join(__dirname, "psixolog_data.json");

let db = {
  xabarlar: {}, // "psixologId_msgId": { mijozId, yonalish, murojaatRaqami }
  murojaatlar: {}, // "raqam": { mijozId, yonalish, holat, vaqt }
  foydalanuvchilar: [],
  jamiMurojaatlar: 0,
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

// O'zbekiston vaqti (UTC+5) bo'yicha tungi vaqtni tekshirish (23:00 - 08:00)
function tungiVaqtmi() {
  const hozir = new Date();
  const uzbSoat = (hozir.getUTCHours() + 5) % 24;
  return uzbSoat >= 23 || uzbSoat < 8;
}

const foydalanuvchiHolati = new Map();
const broadcastHolati = new Set();
const oxirgiXabarVaqti = new Map();

const YONALISHLAR = [
  "😔 Tushkunlik va stress",
  "💔 Oila va munosabatlar",
  "😰 Qo‘rquv va xavotir",
  "🪞 O‘ziga ishonch va rivojlanish",
  "🌧 Yolg‘izlik va ichki og‘riq",
  "🕊 Boshqa mavzu / Shunchaki dardlashish",
];

// Tugmalar
const asosiyTugma = new Keyboard()
  .text("💬 Psixologga anonim yozish")
  .row()
  .text("🔒 Maxfiylik kafolati")
  .text("🆘 Favqulodda yordam")
  .resized();

const yonalishlarTugmasi = new Keyboard()
  .text("😔 Tushkunlik va stress")
  .text("💔 Oila va munosabatlar")
  .row()
  .text("😰 Qo‘rquv va xavotir")
  .text("🪞 O‘ziga ishonch va rivojlanish")
  .row()
  .text("🌧 Yolg‘izlik va ichki og‘riq")
  .row()
  .text("🕊 Boshqa mavzu / Shunchaki dardlashish")
  .row()
  .text("❌ Bekor qilish")
  .resized();

const bekorQilishTugma = new Keyboard().text("❌ Bekor qilish").resized();

// /start buyrug'i
bot.command("start", async (ctx) => {
  const userId = ctx.from.id;
  foydalanuvchiHolati.delete(userId);
  broadcastHolati.delete(userId);

  if (!PSIXOLOG_IDS.includes(userId) && !db.foydalanuvchilar.includes(userId)) {
    db.foydalanuvchilar.push(userId);
    bazaniSaqlash();
  }

  if (PSIXOLOG_IDS.includes(userId)) {
    await ctx.reply(
      "👨‍⚕️ **Psixolog paneliga xush kelibsiz!**\n\n" +
        "**Ishlash tartibi va buyruqlar:**\n" +
        "• Mijozga javob berish uchun kelgan xabarga **Reply** qiling\n" +
        "• /stats — Umumiy statistika\n" +
        "• /unanswered — Javob kutilayotgan suhbatlar\n" +
        "• /broadcast — Barcha foydalanuvchilarga foydali xabar yuborish",
      { parse_mode: "Markdown" },
    );
  } else {
    await ctx.reply(
      "🤍 **Xush kelibsiz! Bu yer — sizning xavfsiz hududingiz.**\n\n" +
        "Psixolog qabuliga borishga tortinayotgan bo‘lsangiz yoki ichingizdagi og‘riqlarni hech kim bilishini istamasangiz, bu yerda **100% anonim** tarzda mutaxassis bilan suhbatlashishingiz mumkin.\n\n" +
        "🔒 *Ismingiz, raqamingiz va profilingiz psixologga mutlaqo ko‘rinmaydi.*\n" +
        "🕊 *Bu yerda sizni hech kim ayblamaydi va hukm qilmaydi.*\n\n" +
        "Suhbatni boshlash uchun pastdagi tugmani bosing 👇",
      { reply_markup: asosiyTugma, parse_mode: "Markdown" },
    );
  }
});

// /stats — Statistika
bot.command("stats", async (ctx) => {
  if (!PSIXOLOG_IDS.includes(ctx.from.id)) return;

  const royxat = Object.values(db.murojaatlar);
  const yakunlangan = royxat.filter((m) => m.holat === "hal_qilindi").length;
  const jarayonda = royxat.filter((m) => m.holat === "jarayonda").length;
  const yangi = royxat.filter((m) => m.holat === "yangi").length;

  await ctx.reply(
    "📊 **Anonim Psixolog Statistikasi:**\n\n" +
      `👥 Jami foydalanuvchilar: **${db.foydalanuvchilar.length} ta**\n` +
      `📩 Jami murojaatlar: **${db.jamiMurojaatlar} ta**\n` +
      `🆕 Yangi (javob kutilmoqda): **${yangi} ta**\n` +
      `⏳ Muloqot jarayonida: **${jarayonda} ta**\n` +
      `✅ Javob berilgan / yakunlangan: **${yakunlangan} ta**`,
    { parse_mode: "Markdown" },
  );
});

// /unanswered — Javob berilmagan murojaatlar
bot.command("unanswered", async (ctx) => {
  if (!PSIXOLOG_IDS.includes(ctx.from.id)) return;

  const javobsizlar = Object.entries(db.murojaatlar).filter(
    ([, m]) => m.holat === "yangi" || m.holat === "jarayonda",
  );

  if (javobsizlar.length === 0) {
    await ctx.reply("🎉 **Hozircha barcha murojaatlarga javob berilgan!**", {
      parse_mode: "Markdown",
    });
    return;
  }

  let matn = `📋 **Javob kutilayotgan murojaatlar (${javobsizlar.length} ta):**\n\n`;
  javobsizlar.slice(-20).forEach(([raqam, m]) => {
    const belgi = m.holat === "jarayonda" ? "⏳" : "🆕";
    matn += `${belgi} **Mijoz #${raqam}** — ${m.yonalish} _(${m.vaqt})_\n`;
  });
  matn += "\n_Javob berish uchun chatdagi o‘sha xabarni topib Reply qiling._";

  await ctx.reply(matn, { parse_mode: "Markdown" });
});

// /broadcast — Ommaviy foydali xabar yuborish
bot.command("broadcast", async (ctx) => {
  const userId = ctx.from.id;
  if (!PSIXOLOG_IDS.includes(userId)) return;

  broadcastHolati.add(userId);
  await ctx.reply(
    `📢 **Barcha foydalanuvchilarga xabar yuborish**\n\n` +
      `Hozirda botda **${db.foydalanuvchilar.length} ta** foydalanuvchi bor.\n` +
      `Ularga yubormoqchi bo‘lgan ruhlantiruvchi xabar yoki e’lonni yozing:\n\n` +
      `_(Bekor qilish uchun /cancel yozing)_`,
    { parse_mode: "Markdown" },
  );
});

bot.command("cancel", async (ctx) => {
  if (PSIXOLOG_IDS.includes(ctx.from.id)) {
    broadcastHolati.delete(ctx.from.id);
    await ctx.reply("❌ Xabar yuborish bekor qilindi.");
  }
});

// INLINE TUGMALARNI QAYTA ISHLASH
bot.on("callback_query:data", async (ctx) => {
  const userId = ctx.from.id;
  const data = ctx.callbackQuery.data;

  // Foydalanuvchi "Suhbatni davom ettirish" tugmasini bossa
  if (data.startsWith("davom_")) {
    const [, raqam, yonalishIndex] = data.split("_");
    const yonalish = YONALISHLAR[Number(yonalishIndex)] || "🕊 Suhbat davomi";

    foydalanuvchiHolati.set(userId, {
      qadam: "matn",
      yonalish: yonalish,
      mavjudRaqam: Number(raqam),
    });

    await ctx.answerCallbackQuery();
    await ctx.reply(
      `✍️ **#${raqam}-suhbatni davom ettirish:**\n\n` +
        "Psixologga aytmoqchi bo‘lgan keyingi fikrlaringizni yozing (matn yoki ovozli xabar):",
      { reply_markup: bekorQilishTugma, parse_mode: "Markdown" },
    );
    return;
  }

  // Psixologlar uchun holat tugmalari
  if (!PSIXOLOG_IDS.includes(userId)) return;

  const [amal, raqam, mijozIdStr] = data.split("_");
  const mijozId = Number(mijozIdStr);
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
        mijozId,
        `⏳ **Psixolog xabaringizni (#${raqam}) o‘qimoqda...**\n` +
          "Mutaxassis vaziyatingizni tahlil qilib, tez orada sizga batafsil javob yozadi.",
        { parse_mode: "Markdown" },
      );
    } catch (e) {}

    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard().text(
        "✅ Suhbatni yakunlash",
        `hal_${raqam}_${mijozId}`,
      ),
    });
    await ctx.answerCallbackQuery({
      text: "Mijozga xabar berildi!",
    });
  } else if (amal === "hal") {
    murojaat.holat = "hal_qilindi";
    bazaniSaqlash();

    try {
      await bot.api.sendMessage(
        mijozId,
        `🤍 **#${raqam}-raqamli suhbat yakunlandi.**\n` +
          "O‘zingizni ehtiyot qiling! Istagan vaqtingizda yana anonim tarzda yozishingiz mumkin.",
        { parse_mode: "Markdown" },
      );
    } catch (e) {}

    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    await ctx.reply(`✅ **Mijoz #${raqam}** bilan suhbat yakunlandi.`, {
      parse_mode: "Markdown",
    });
    await ctx.answerCallbackQuery({ text: "Suhbat yakunlandi!" });
  }
});

// Maxfiylik kafolati
bot.hears("🔒 Maxfiylik kafolati", async (ctx) => {
  await ctx.reply(
    "🛡 **100% Anonimlik va Maxfiylik Kafolati:**\n\n" +
      "1. **Shaxsingiz yashirin:** Psixolog sizning ismingizni, @username manzilingizni, telefon raqamingizni va profilingiz rasmini ko‘rmaydi.\n" +
      "2. **Faqat raqam ko‘rinadi:** Siz tizimda shunchaki *«Mijoz #12»* kabi raqam ostida ko‘rinasiz.\n" +
      "3. **Hukmsiz muhit:** Mutaxassislar kasbiy etika qoidalariga qat’iy amal qiladi.\n\n" +
      "Bu yerda o‘zingizni butunlay erkin his qilishingiz mumkin. 🤍",
    { parse_mode: "Markdown" },
  );
});

// Favqulodda yordam
bot.hears("🆘 Favqulodda yordam", async (ctx) => {
  await ctx.reply(
    "🆘 **Agar hozir o‘zingizni juda yomon his qilayotgan bo‘lsangiz:**\n\n" +
      "Yolg‘iz emassiz. Agar hayotingizga xavf tug‘diruvchi og‘ir holatda bo‘lsangiz, iltimos, kechiktirmay mutaxassislarga qo‘ng‘iroq qiling:\n\n" +
      "📞 **O‘zbekiston bo‘yicha yagona ishonch telefoni:** `1197` yoki `103` (Tez yordam)\n" +
      "📞 **Respublika psixologik yordam markazi:** `+998 71 200-00-00`\n\n" +
      "Shuningdek, shu bot orqali ham hoziroq yozishingiz mumkin — psixologimiz sizni eshitishga tayyor. 🤍",
    { parse_mode: "Markdown" },
  );
});

bot.hears("❌ Bekor qilish", async (ctx) => {
  foydalanuvchiHolati.delete(ctx.from.id);
  await ctx.reply(
    "Amal bekor qilindi. Istagan vaqtingizda qaytishingiz mumkin.",
    {
      reply_markup: asosiyTugma,
    },
  );
});

// Suhbatni boshlash
bot.hears("💬 Psixologga anonim yozish", async (ctx) => {
  const userId = ctx.from.id;
  if (PSIXOLOG_IDS.includes(userId)) return;

  const oxirgiVaqt = oxirgiXabarVaqti.get(userId) || 0;
  const otganSoniya = Math.floor((Date.now() - oxirgiVaqt) / 1000);

  if (otganSoniya < SPAM_KUTISH_VAQTI) {
    await ctx.reply(
      `⏳ Iltimos, yangi xabar yuborishdan oldin **${SPAM_KUTISH_VAQTI - otganSoniya} soniya** kuting.`,
      { parse_mode: "Markdown" },
    );
    return;
  }

  foydalanuvchiHolati.set(userId, { qadam: "yonalish" });
  await ctx.reply(
    "🌿 **Sizni qaysi mavzu ko‘proq bezovta qilmoqda?**\n\n" +
      "O‘zingizga yaqin bo‘lgan yo‘nalishni tanlang:",
    {
      reply_markup: yonalishlarTugmasi,
      parse_mode: "Markdown",
    },
  );
});

// Barcha xabarlarni qayta ishlash
bot.on("message", async (ctx) => {
  const userId = ctx.from.id;
  const matn = ctx.message.text;

  // A) PSIXOLOGLAR UCHUN
  if (PSIXOLOG_IDS.includes(userId)) {
    // 1. Ommaviy xabar yuborish
    if (broadcastHolati.has(userId)) {
      broadcastHolati.delete(userId);
      let yuborildi = 0;
      let bloklagan = 0;

      await ctx.reply("⏳ Xabar barcha foydalanuvchilarga yuborilmoqda...");

      for (const mijozId of db.foydalanuvchilar) {
        try {
          await bot.api.sendMessage(
            mijozId,
            "🕊 **Psixologdan foydali tavsiya:**",
            { parse_mode: "Markdown" },
          );
          await ctx.copyMessage(mijozId);
          yuborildi++;
        } catch (e) {
          bloklagan++;
        }
      }

      await ctx.reply(
        `✅ **Xabar yuborish yakunlandi!**\n\n` +
          `📨 Yetib bordi: **${yuborildi} ta** foydalanuvchiga\n` +
          `🚫 Botni to‘xtatganlar: **${bloklagan} ta**`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    // 2. Mijozga Reply (Javob) berish
    if (ctx.message.reply_to_message) {
      const key = `${userId}_${ctx.message.reply_to_message.message_id}`;
      const malumot = db.xabarlar[key];

      if (malumot) {
        const yonalishIndex = YONALISHLAR.indexOf(malumot.yonalish);
        const javobYozishTugmasi = new InlineKeyboard().text(
          "✍️ Psixologga javob yozish",
          `davom_${malumot.murojaatRaqami}_${yonalishIndex >= 0 ? yonalishIndex : 5}`,
        );

        try {
          await bot.api.sendMessage(
            malumot.mijozId,
            `🩺 **Psixologdan javob keldi (Murojaat #${malumot.murojaatRaqami}):**\n` +
              `🌿 Mavzu: *${malumot.yonalish}*\n` +
              "────────────────────",
            { parse_mode: "Markdown" },
          );
          await ctx.copyMessage(malumot.mijozId, {
            reply_markup: javobYozishTugmasi,
          });

          await ctx.reply("✅ Javobingiz mijozga anonim tarzda yetkazildi!", {
            reply_to_message_id: ctx.message.message_id,
          });

          if (db.murojaatlar[malumot.murojaatRaqami]) {
            db.murojaatlar[malumot.murojaatRaqami].holat = "jarayonda";
          }
          bazaniSaqlash();

          // Boshqa psixologlarni ogohlantirish (bir xil mijozga ikki kishi yozmasligi uchun)
          for (const boshqaPsixolog of PSIXOLOG_IDS) {
            if (boshqaPsixolog !== userId) {
              try {
                await bot.api.sendMessage(
                  boshqaPsixolog,
                  `ℹ️ **Mijoz #${malumot.murojaatRaqami}** (${malumot.yonalish}) murojaatiga boshqa psixolog javob berdi.`,
                  { parse_mode: "Markdown" },
                );
              } catch (e) {}
            }
          }
        } catch (err) {
          await ctx.reply(
            "❌ Xatolik: Foydalanuvchi botni bloklagan bo‘lishi mumkin.",
          );
        }
      } else {
        await ctx.reply("⚠️ Bu xabar egasi topilmadi.");
      }
    } else {
      await ctx.reply(
        "ℹ️ Javob berish uchun mijozdan kelgan xabarga **Reply** qiling.",
        { parse_mode: "Markdown" },
      );
    }
    return;
  }

  // B) FOYDALANUVCHILAR (MIJOZLAR) UCHUN
  const holat = foydalanuvchiHolati.get(userId);

  if (holat && holat.qadam === "yonalish") {
    if (matn && YONALISHLAR.includes(matn)) {
      foydalanuvchiHolati.set(userId, { qadam: "matn", yonalish: matn });
      await ctx.reply(
        `🌿 Tanlangan mavzu: **${matn}**\n\n` +
          "📝 **Endi ichingizdagi barcha fikrlarni erkin yozing:**\n" +
          "*(Nima his qilayotganingizni, sizni nima qiynayotganini batafsil yozishingiz mumkin. Ovozli xabar yuborsangiz ham bo‘ladi)*\n\n" +
          "🔒 *Xavotir olmang, shaxsingiz mutlaqo sir qoladi.*",
        { reply_markup: bekorQilishTugma, parse_mode: "Markdown" },
      );
    } else {
      await ctx.reply("⚠️ Iltimos, pastdagi tugmalardan birini tanlang:", {
        reply_markup: yonalishlarTugmasi,
      });
    }
    return;
  }

  if (holat && holat.qadam === "matn") {
    let raqam;
    if (holat.mavjudRaqam) {
      raqam = holat.mavjudRaqam;
    } else {
      db.jamiMurojaatlar += 1;
      raqam = db.jamiMurojaatlar;
    }

    const tanlanganYonalish = holat.yonalish;
    const hozirgiVaqt = new Date().toLocaleDateString("uz-UZ");
    let yuborildi = false;

    const psixologTugmalari = new InlineKeyboard()
      .text("⏳ O‘qilmoqda", `jarayonda_${raqam}_${userId}`)
      .text("✅ Yakunlash", `hal_${raqam}_${userId}`);

    const sarlavha = holat.mavjudRaqam
      ? `💬 **Mijoz #${raqam} dan qo‘shimcha xabar**\n`
      : `📩 **Yangi anonim murojaat — Mijoz #${raqam}**\n`;

    for (const psixologId of PSIXOLOG_IDS) {
      try {
        await bot.api.sendMessage(
          psixologId,
          sarlavha +
            `🌿 Mavzu: **${tanlanganYonalish}**\n` +
            "────────────────────",
          { parse_mode: "Markdown", reply_markup: psixologTugmalari },
        );
        const sentMsg = await ctx.copyMessage(psixologId);

        db.xabarlar[`${psixologId}_${sentMsg.message_id}`] = {
          mijozId: userId,
          yonalish: tanlanganYonalish,
          murojaatRaqami: raqam,
        };
        yuborildi = true;
      } catch (err) {
        console.error(`Psixolog (${psixologId}) xatosi:`, err.message);
      }
    }

    if (yuborildi) {
      db.murojaatlar[raqam] = {
        mijozId: userId,
        yonalish: tanlanganYonalish,
        holat: "yangi",
        vaqt: hozirgiVaqt,
      };
      bazaniSaqlash();
      oxirgiXabarVaqti.set(userId, Date.now());

      let javobMatni = `🤍 **Xabaringiz (#${raqam}) psixologga anonim tarzda yetkazildi.**\n\n`;
      if (tungiVaqtmi()) {
        javobMatni +=
          "🌙 *Hozir tungi vaqt bo‘lgani sababli, mutaxassis xabaringizni ertaga ertalab o‘qib, albatta javob beradi. O‘zingizni ehtiyot qiling!*";
      } else {
        javobMatni +=
          "Mutaxassis xabaringizni ko‘rib chiqib, tez orada shu chatga javob yozadi. Iltimos, biroz kuting.";
      }

      await ctx.reply(javobMatni, {
        reply_markup: asosiyTugma,
        parse_mode: "Markdown",
      });
    } else {
      await ctx.reply(
        "⚠️ Texnik xatolik yuz berdi. Birozdan so‘ng qayta urinib ko‘ring.",
        {
          reply_markup: asosiyTugma,
        },
      );
    }

    foydalanuvchiHolati.delete(userId);
    return;
  }

  await ctx.reply(
    "Psixologga anonim xabar yozish uchun pastdagi **«💬 Psixologga anonim yozish»** tugmasini bosing 👇",
    {
      reply_markup: asosiyTugma,
      parse_mode: "Markdown",
    },
  );
});

bot.catch((err) => console.error("Botda xatolik:", err));

const PORT = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Anonim Psixolog Boti 24/7 ishlamoqda!");
  })
  .listen(PORT, () => {
    console.log(`Server ${PORT}-portda ishga tushdi`);
  });

bot.start();
