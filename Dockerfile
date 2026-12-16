# Container image for fps.ms. The persistent folder holds the event outbox used from Phase 3 on.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY template.json ./
COPY src ./src

# fps.ms mounts its persistent volume here. Keep the outbox in this folder.
ENV DATA_DIR=/data
ENV HEALTH_HOST=0.0.0.0
ENV HEALTH_PORT=8080
VOLUME ["/data"]
EXPOSE 8080

CMD ["node", "src/index.js"]
