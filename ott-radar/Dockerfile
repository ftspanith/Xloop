FROM node:22-alpine
WORKDIR /app
COPY source.tar.gz /tmp/source.tar.gz
RUN tar -xzf /tmp/source.tar.gz -C /app \
 && rm /tmp/source.tar.gz \
 && npm install --omit=dev
ENV NODE_ENV=production
CMD ["npm", "start"]
