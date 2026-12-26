-- Environment variables of a released app, encrypted, and when they last changed.
ALTER TABLE "deployments" ADD COLUMN "variables_changed_at" TIMESTAMP(3);

CREATE TABLE "deployment_variables" (
    "deployment_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deployment_variables_pkey" PRIMARY KEY ("deployment_id","name")
);

ALTER TABLE "deployment_variables" ADD CONSTRAINT "deployment_variables_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
