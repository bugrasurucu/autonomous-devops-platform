-- CreateTable
CREATE TABLE "cloud_connections" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "role_arn" TEXT NOT NULL,
    "state_bucket" TEXT NOT NULL,
    "state_region" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cloud_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cloud_connections_org_id_environment_key" ON "cloud_connections"("org_id", "environment");

-- AddForeignKey
ALTER TABLE "cloud_connections" ADD CONSTRAINT "cloud_connections_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
