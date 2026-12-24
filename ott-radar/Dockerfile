FROM node:22-alpine
WORKDIR /app
COPY source.tar.gz /tmp/source.tar.gz
COPY notification-patch-01.b64 /tmp/notification-patch-01.b64
COPY notification-patch-02.b64 /tmp/notification-patch-02.b64
RUN apk add --no-cache patch  && cat /tmp/notification-patch-01.b64 /tmp/notification-patch-02.b64 | base64 -d | gzip -d > /tmp/notification-metadata.patch  && tar -xzf /tmp/source.tar.gz -C /app  && patch -p1 -d /app < /tmp/notification-metadata.patch  && rm /tmp/source.tar.gz /tmp/notification-patch-01.b64 /tmp/notification-patch-02.b64 /tmp/notification-metadata.patch  && npm install --omit=dev
ENV NODE_ENV=production
CMD ["npm", "start"]
