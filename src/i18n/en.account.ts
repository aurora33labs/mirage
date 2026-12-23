// account: ver index.ts. Idioma de referencia. Claves "ui.*" van al navegador; el resto, servidor/vistas.
export default {
  // ---------- API / login ----------
  'login.disabled': 'This account is disabled. Ask an administrator to re-enable it.',
  'err.tokenScope': 'This token can only publish: it cannot delete sites, change their settings or roll back versions.',
  'err.invalidAvatar': 'Invalid avatar',
  'err.emailNeedsPassword': 'Enter your current password to change your email',
  'err.cantDisableSelf': "You can't disable your own account",
  'err.invalidTokenExpires': 'Invalid expiry. Use: {list}',

  // ---------- perfil (vista de la página Tokens → Cuenta) ----------
  'profile.title': 'Profile',
  'profile.desc': 'Your name, email and avatar in the panel.',
  'profile.avatar': 'Avatar',
  'profile.figure': 'Picture',
  'profile.color': 'Color',
  'profile.group.formal': 'Formal',
  'profile.group.semi': 'Semi-serious',
  'profile.group.fun': 'Fun',
  'profile.name': 'Name',
  'profile.email': 'Email',
  'profile.currentPassword': 'Current password',
  'profile.currentPasswordHint': 'Required to change your email.',
  'profile.save': 'Save profile',
  'avatar.arch': 'Arch',
  'avatar.facets': 'Facets',
  'avatar.ripples': 'Ripples',
  'avatar.summit': 'Summit',
  'avatar.planet': 'Planet',
  'avatar.bird': 'Paper bird',
  'avatar.cat': 'Cat',
  'avatar.robot': 'Robot',
  'avatar.ghost': 'Ghost',
  'avatar.cactus': 'Cactus',
  'avatarColor.violet': 'Violet',
  'avatarColor.blue': 'Blue',
  'avatarColor.teal': 'Teal',
  'avatarColor.green': 'Green',
  'avatarColor.amber': 'Amber',
  'avatarColor.orange': 'Orange',
  'avatarColor.rose': 'Rose',
  'avatarColor.slate': 'Slate',

  // ---------- diálogo de token ----------
  'tokens.dialogDescScope': 'For the CLI, scripts or the Claude connector. Choose what it can do and when it expires.',
  'tokens.scope': 'Permissions',
  'tokens.scope.publish': 'Publish only',
  'tokens.scope.publishDesc': "Publishes and replaces your sites. Can't delete them or change their settings.",
  'tokens.scope.full': 'Full',
  'tokens.scope.fullDesc': 'Publish, edit and delete your sites, like you in the panel.',
  'tokens.expires': 'Expires',
  'tokens.expires.30d': 'In 30 days',
  'tokens.expires.90d': 'In 90 days',
  'tokens.expires.1y': 'In 1 year',
  'tokens.expires.never': 'Never',
  'connect.claudeAiScope': 'Tip: create this token as “Publish only”. If the URL leaks, nobody can delete your sites with it.',

  // ---------- navegador ----------
  'ui.tokens.col.access': 'Access',
  'ui.tokens.scope.full': 'Full',
  'ui.tokens.scope.publish': 'Publish only',
  'ui.tokens.expiresOn': 'Expires {date}',
  'ui.tokens.noExpiry': 'No expiry',
  'ui.tokens.expired': 'Expired',
  'ui.profile.saved': 'Profile updated',
  'ui.profile.needPassword': 'Enter your current password to change your email.',
  'ui.users.disabled': 'Disabled',
  'ui.users.disable': 'Disable…',
  'ui.users.enable': 'Re-enable',
  'ui.disableUser.title': 'Disable {email}?',
  'ui.disableUser.desc': 'They won’t be able to sign in and their tokens will stop working. Their sites stay online. You can re-enable them at any time.',
  'ui.disableUser.confirm': 'Disable',
  'ui.toast.userDisabled': 'User disabled',
  'ui.toast.userEnabled': 'User re-enabled',

  // ---------- mirage-admin (CLI de recuperación) ----------
  'madmin.help': `mirage-admin — recovery and maintenance (runs on the server, next to the data)

Usage: mirage-admin <command> [options]

  reset-password <email> [--password X]  Set a new password (generated if omitted) and sign the user out
  create-admin <email> [--password X]    Create an admin account
  enable <email>                         Re-enable a disabled account
  list-users                             List accounts
  backup <file.tgz>                      Consistent backup: database, sites, versions and secret
  help                                   Show this help

In Docker: docker exec <container> mirage-admin reset-password you@example.com`,
  'madmin.unknownCmd': 'Unknown command: {cmd}. Run "mirage-admin help".',
  'madmin.missingArg': 'Missing argument: {name}',
  'madmin.userNotFound': 'No user with email {email}',
  'madmin.userExists': 'A user with email {email} already exists (use reset-password / enable)',
  'madmin.invalidEmail': 'Invalid email',
  'madmin.passwordTooShort': 'The password must be at least {min} characters',
  'madmin.passwordReset': 'Password reset for {email}. Their sessions were closed.',
  'madmin.stillDisabled': 'Note: the account is disabled. Re-enable it with: mirage-admin enable {email}',
  'madmin.generated': 'New password (shown only once): {password}',
  'madmin.adminCreated': 'Admin created: {email}',
  'madmin.enabled': 'Account re-enabled: {email}',
  'madmin.alreadyEnabled': '{email} was already enabled',
  'madmin.col.id': 'ID',
  'madmin.col.email': 'EMAIL',
  'madmin.col.role': 'ROLE',
  'madmin.col.status': 'STATUS',
  'madmin.col.created': 'CREATED',
  'madmin.status.active': 'active',
  'madmin.status.disabled': 'disabled',
  'madmin.noUsers': 'No users',
  'madmin.backupDone': 'Backup created: {file} ({size})',
  'madmin.backupFailed': 'Backup failed: {error}',
} satisfies Record<string, string>;
