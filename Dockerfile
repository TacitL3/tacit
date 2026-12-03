FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY client ./client
ENV NODE_ENV=production PORT=8080 DATA_PATH=/data/tacit.json
EXPOSE 8080
CMD ["node", "--max-old-space-size=320", "server/index.js"]
