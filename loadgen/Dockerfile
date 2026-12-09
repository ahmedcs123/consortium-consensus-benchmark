# Load generator image: same Node base image (same digest) as the exam study, already cached on the laptop.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY build ./build
COPY src ./src
ENTRYPOINT ["node", "src/run.mjs"]
