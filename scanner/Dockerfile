# Orbitron job image: OpenTofu + Checkov + Hadolint + Trivy + kubectl. Run ONLY by the runner, one job per container:
#   tar -c -C <artifacts> . | docker run --rm -i --network none --read-only ... orbitron-scanner <validate|checkov|hadolint>
#   docker save <image> | docker run --rm -i --network none ... orbitron-scanner trivy-image
# Kubernetes releases use the same image for their kubectl jobs and for the port-forward in front of a release.
FROM python:3.12-slim
RUN pip install --no-cache-dir checkov==3.4.* \
 && useradd --uid 10001 --create-home --shell /usr/sbin/nologin scan
COPY --from=ghcr.io/opentofu/opentofu:1.13 /usr/local/bin/tofu /usr/local/bin/tofu
COPY --from=hadolint/hadolint:v2.16.1-alpine /bin/hadolint /usr/local/bin/hadolint
COPY --from=registry.k8s.io/kubectl:v1.37.4 /bin/kubectl /usr/local/bin/kubectl
COPY --from=aquasec/trivy:0.77.0 /usr/local/bin/trivy /usr/local/bin/trivy
# The vulnerability DB is downloaded once, here, and baked in read-only: scan jobs have no network and never update it,
# so results are as current as this image's build (the date is reported with every scan as dbUpdatedAt).
RUN trivy image --download-db-only --cache-dir /opt/trivy --no-progress && chmod -R a+rX /opt/trivy
COPY scan.sh /usr/local/bin/scan
COPY provision.sh /usr/local/bin/provision
COPY cloud.sh /usr/local/bin/cloud
COPY mirror.sh /usr/local/bin/mirror
COPY kube.sh /usr/local/bin/kube
# /state is initialised from the image the first time a named volume is mounted, so uid 10001 can write to it
RUN chmod 0755 /usr/local/bin/scan /usr/local/bin/provision /usr/local/bin/cloud /usr/local/bin/mirror /usr/local/bin/kube && mkdir -p /state /mirror && chown 10001:10001 /state /mirror
ENV HOME=/tmp \
    TF_IN_AUTOMATION=1 TF_INPUT=0 CHECKPOINT_DISABLE=1 \
    BC_SKIP_MAPPING=TRUE CHECKOV_DISABLE_UPDATE_CHECK=1 PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
# scan jobs use the default entrypoint; provisioning and Kubernetes jobs override it
ENTRYPOINT ["/usr/local/bin/scan"]
