# Orbitron scanner job image: OpenTofu + Checkov + Hadolint. Run ONLY by the runner, one tool per container:
#   tar -c -C <artifacts> . | docker run --rm -i --network none --read-only ... orbitron-scanner <validate|checkov|hadolint>
FROM python:3.12-slim
RUN pip install --no-cache-dir checkov==3.2.* \
 && useradd --uid 10001 --create-home --shell /usr/sbin/nologin scan
COPY --from=ghcr.io/opentofu/opentofu:1.10 /usr/local/bin/tofu /usr/local/bin/tofu
COPY --from=hadolint/hadolint:v2.12.0-alpine /bin/hadolint /usr/local/bin/hadolint
COPY scan.sh /usr/local/bin/scan
COPY provision.sh /usr/local/bin/provision
COPY mirror.sh /usr/local/bin/mirror
# /state is initialised from the image the first time a named volume is mounted, so uid 10001 can write to it
RUN chmod 0755 /usr/local/bin/scan /usr/local/bin/provision /usr/local/bin/mirror && mkdir -p /state /mirror && chown 10001:10001 /state /mirror
ENV HOME=/tmp \
    TF_IN_AUTOMATION=1 TF_INPUT=0 CHECKPOINT_DISABLE=1 \
    BC_SKIP_MAPPING=TRUE CHECKOV_DISABLE_UPDATE_CHECK=1 PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
# scan jobs use the default entrypoint; provisioning jobs override it with /usr/local/bin/provision
ENTRYPOINT ["/usr/local/bin/scan"]
