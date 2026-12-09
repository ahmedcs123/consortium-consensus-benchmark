# Fabric CLI tools image (the official fabric-tools image is deprecated in Fabric 3.x,
# so we install the published Fabric binaries into a small Ubuntu image).
FROM ubuntu:24.04
ARG FABRIC_VERSION=3.1.4
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates jq tar \
    && rm -rf /var/lib/apt/lists/*
RUN curl -sSL -o /tmp/fabric.tgz \
      https://github.com/hyperledger/fabric/releases/download/v${FABRIC_VERSION}/hyperledger-fabric-linux-amd64-${FABRIC_VERSION}.tar.gz \
    && mkdir -p /opt/fabric && tar -xzf /tmp/fabric.tgz -C /opt/fabric && rm /tmp/fabric.tgz
ENV PATH=/opt/fabric/bin:$PATH \
    FABRIC_CFG_PATH=/opt/fabric/config
WORKDIR /network
