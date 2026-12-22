const names = [
  /^\.env/,
  /\.env$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|gpg)$/,
  /\.(tfvars(\.json)?|tfstate(\.backup)?)$/,
  /^[._]?(npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg)$/,
  /^(.*[-_.])?(credentials?|secrets?|service[-_]?account([-_]?key)?)([-_.].*)?\.(json|ya?ml|toml|ini|txt|xml|properties)$/,
  /-firebase-adminsdk-.*\.json$/,
  /^(credentials|secrets?)$/,
];
const folders = [".ssh", ".aws", ".gnupg", ".kube", ".docker", "secrets"];
/** Whether a file likely holds keys or passwords, judged by its name alone. */
export function looksSecret(path: string) {
  const parts = path.toLowerCase().split("/");
  const name = parts.pop()!;
  return names.some((pattern) => pattern.test(name)) || parts.some((part) => folders.includes(part));
}
