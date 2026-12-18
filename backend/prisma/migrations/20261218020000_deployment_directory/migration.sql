-- A deployment can build one folder of a repository (a service in a monorepo).
ALTER TABLE "deployments" ADD COLUMN "repo_directory" TEXT;
