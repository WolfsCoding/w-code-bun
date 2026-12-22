import { expect, test } from "bun:test";
import { looksSecret } from "./secrets";

test("files that usually hold keys or passwords are recognised by name", () => {
  for (const path of [
    ".env",
    "apps/web/.env.local",
    ".ENV.production",
    ".envrc",
    "config/prod.env",
    "certs/server.key",
    "certs/server.pem",
    "id_rsa",
    "keys/id_ed25519.pub",
    ".npmrc",
    ".netrc",
    "infra/live.tfvars",
    "credentials.json",
    "google-service-account.json",
    "app.secrets.yaml",
    "home/.aws/config",
    "serviceAccountKey.json",
    "orbit-firebase-adminsdk-x1y2z-0123456789.json",
    "infra/terraform.tfstate",
    "infra/terraform.tfstate.backup",
    "infra/live.tfvars.json",
    "home/.kube/config",
    ".docker/config.json",
    "deploy/secrets/database.txt",
  ])
    expect(looksSecret(path), path).toBeTrue();
  for (const path of [
    "src/environment.ts",
    "src/secrets.ts",
    "src/keyboard.ts",
    "docs/keys.md",
    "src/env/index.ts",
    "monkey.txt",
    "package.json",
  ])
    expect(looksSecret(path), path).toBeFalse();
});
