const names = [
  /^\.env/,
  /\.env$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|gpg|tfvars)$/,
  /^[._]?(npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg)$/,
  /^(.*[-_.])?(credentials?|secrets?|service[-_]?account)([-_.].*)?\.(json|ya?ml|toml|ini|txt|xml|properties)$/,
  /^(credentials|secrets?)$/,
];
/** Whether a file likely holds keys or passwords, judged by its name alone. */
export function looksSecret(path: string) {
  const parts = path.toLowerCase().split("/");
  const name = parts.pop()!;
  return (
    names.some((pattern) => pattern.test(name)) ||
    parts.some((folder) => [".ssh", ".aws", ".gnupg"].includes(folder))
  );
}
