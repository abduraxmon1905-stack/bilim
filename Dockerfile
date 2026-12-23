FROM node:20-alpine

WORKDIR /app

# Asosiy package.json va start.js ni ko'chirish
COPY package.json start.js ./

# Uchala botning papkalarini ko'chirish
COPY pubg-shop-bot/backend ./pubg-shop-bot/backend
COPY ariza ./ariza
COPY psixologiysa ./psixologiysa

# Kutubxonalarni o'rnatish
RUN cd pubg-shop-bot/backend && npm install --omit=dev \
    && cd ../../ariza && npm install --omit=dev \
    && cd ../psixologiysa && npm install --omit=dev

# Back4App portni ko'rishi uchun
EXPOSE 3000

# Barcha botlarni parallel ishga tushirish
CMD ["node", "start.js"]