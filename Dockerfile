FROM node:24-alpine
WORKDIR /app
COPY package.json jobs.mjs feeds.mjs score.mjs filters.example.json ./
USER node
ENTRYPOINT ["node", "jobs.mjs"]
