# Same Node base image (same digest) as the load generator of the exam study, so it is already
# cached on the laptop and does not need to be downloaded again.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
WORKDIR /usr/src/app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY index.js start.sh ./
RUN sed -i 's/\r$//' start.sh && chmod +x start.sh
CMD ["sh", "./start.sh"]
