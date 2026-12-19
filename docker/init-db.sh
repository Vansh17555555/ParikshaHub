#!/bin/sh
# One database and one login per service. A service cannot connect to another's database.
set -e
for s in applications payments allocation admitcards scanning scoring results notifications gateway; do
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres <<SQL
CREATE ROLE $s LOGIN PASSWORD '${SERVICE_DB_PASSWORD}';
CREATE DATABASE $s OWNER $s;
REVOKE CONNECT ON DATABASE $s FROM PUBLIC;
SQL
done
