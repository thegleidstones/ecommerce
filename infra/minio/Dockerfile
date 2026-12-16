# Preparo do MinIO local: o "mc" da Chainguard (sem shell) sobre o wolfi-base (com shell).
# Imagens fixadas pelo digest; atualize as duas juntas.
FROM cgr.dev/chainguard/minio-client@sha256:22eb4134f7aeea47620be87eb369e39734a19aa4bd7914d58391e70c7b483dd0 AS mc

FROM cgr.dev/chainguard/wolfi-base@sha256:cfff18f50a493b2187d38f35387a4ba2c906ecbc9fc80c3434fdb526837ed063
COPY --from=mc /usr/bin/mc /usr/bin/mc
COPY preparar.sh /preparar.sh
USER 65532
ENV HOME=/tmp
ENTRYPOINT ["/bin/sh", "/preparar.sh"]
