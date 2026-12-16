#!/bin/sh
# Prepara o bucket do armazenamento local (equivalente ao R2 de produção). Idempotente.
# - leitura anônima só de GetObject em publico/* (nunca ListBucket);
# - usuário próprio da API, restrito a Get/Put/Delete em originais/* e publico/* (nunca o root).
set -eu

: "${MINIO_ROOT_USER:?}" "${MINIO_ROOT_PASSWORD:?}" "${ARMAZENAMENTO_BUCKET:?}"
: "${ARMAZENAMENTO_CHAVE_ACESSO:?}" "${ARMAZENAMENTO_CHAVE_SECRETA:?}"
BUCKET="$ARMAZENAMENTO_BUCKET"

tentativas=0
until mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
  tentativas=$((tentativas + 1))
  [ "$tentativas" -ge 30 ] && { echo "MinIO não respondeu." >&2; exit 1; }
  sleep 1
done

mc mb --ignore-existing "local/$BUCKET"

cat > /tmp/anonima.json <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": ["*"] },
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::$BUCKET/publico/*"]
    }
  ]
}
JSON
mc anonymous set-json /tmp/anonima.json "local/$BUCKET"

cat > /tmp/api.json <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": ["arn:aws:s3:::$BUCKET/originais/*", "arn:aws:s3:::$BUCKET/publico/*"]
    }
  ]
}
JSON
mc admin policy create local ecommerce-api /tmp/api.json
mc admin user add local "$ARMAZENAMENTO_CHAVE_ACESSO" "$ARMAZENAMENTO_CHAVE_SECRETA"
mc admin policy attach local ecommerce-api --user "$ARMAZENAMENTO_CHAVE_ACESSO" >/dev/null 2>&1 || true
echo "Armazenamento pronto: bucket $BUCKET."
