# syntax=docker/dockerfile:1
# Bildanalysen (docs/BILDANALYS.md). Byggs med repots rot som sammanhang: lib/ är gemensam med appen.
# Modellerna låses med kontrollsumma, så att samma bild alltid ger samma svar.
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
ENV NODE_ENV=production ONNXRUNTIME_NODE_INSTALL=skip
COPY worker-bild/container/package.json worker-bild/container/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# YOLOX-m (Apache 2.0) hittar figurerna. DINOv2-small (Apache 2.0) är samma fil som figurigenkänningen använder.
ADD --checksum=sha256:21ff6cfdeb53b013bac2249599e55f00bff3cfdfdab37ed7a4620818c1d15b3f https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_m.onnx models/detect.onnx
ADD --checksum=sha256:0d5c7ba8421a875e46e5c558a73d5be0725023c5a759f4962127a068cbe4c539 https://pub-7607bf54ec084c489b00232d97f280fd.r2.dev/partmatch/model-2.onnx models/embed.onnx
RUN chmod -R a+rX models
COPY lib/lotvision.js lib/partmatch.js lib/partcrop.js lib/
COPY worker-bild/container/server.mjs worker-bild/container/vision.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
