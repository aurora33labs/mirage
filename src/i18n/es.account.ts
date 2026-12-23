import type en from './en.account.ts';
export default {
  // ---------- API / login ----------
  'login.disabled': 'Esta cuenta está desactivada. Pide a un administrador que la reactive.',
  'err.tokenScope': 'Este token solo puede publicar: no puede borrar sitios, cambiar sus ajustes ni volver a versiones anteriores.',
  'err.invalidAvatar': 'Avatar no válido',
  'err.emailNeedsPassword': 'Escribe tu contraseña actual para cambiar el email',
  'err.cantDisableSelf': 'No puedes desactivar tu propia cuenta',
  'err.invalidTokenExpires': 'Caducidad no válida. Usa: {list}',

  // ---------- perfil (vista de la página Tokens → Cuenta) ----------
  'profile.title': 'Perfil',
  'profile.desc': 'Tu nombre, email y avatar en el panel.',
  'profile.avatar': 'Avatar',
  'profile.figure': 'Dibujo',
  'profile.color': 'Color',
  'profile.group.formal': 'Formales',
  'profile.group.semi': 'Semiserios',
  'profile.group.fun': 'Divertidos',
  'profile.name': 'Nombre',
  'profile.email': 'Email',
  'profile.currentPassword': 'Contraseña actual',
  'profile.currentPasswordHint': 'Necesaria para cambiar el email.',
  'profile.save': 'Guardar perfil',
  'avatar.arch': 'Arco',
  'avatar.facets': 'Facetas',
  'avatar.ripples': 'Ondas',
  'avatar.summit': 'Cumbre',
  'avatar.planet': 'Planeta',
  'avatar.bird': 'Pájaro de papel',
  'avatar.cat': 'Gato',
  'avatar.robot': 'Robot',
  'avatar.ghost': 'Fantasma',
  'avatar.cactus': 'Cactus',
  'avatarColor.violet': 'Violeta',
  'avatarColor.blue': 'Azul',
  'avatarColor.teal': 'Turquesa',
  'avatarColor.green': 'Verde',
  'avatarColor.amber': 'Ámbar',
  'avatarColor.orange': 'Naranja',
  'avatarColor.rose': 'Rosa',
  'avatarColor.slate': 'Pizarra',

  // ---------- diálogo de token ----------
  'tokens.dialogDescScope': 'Para la CLI, scripts o el conector de Claude. Elige qué puede hacer y cuándo caduca.',
  'tokens.scope': 'Permisos',
  'tokens.scope.publish': 'Solo publicar',
  'tokens.scope.publishDesc': 'Publica y reemplaza tus sitios. No puede borrarlos ni cambiar sus ajustes.',
  'tokens.scope.full': 'Completo',
  'tokens.scope.fullDesc': 'Publica, edita y borra tus sitios, como tú en el panel.',
  'tokens.expires': 'Caducidad',
  'tokens.expires.30d': 'En 30 días',
  'tokens.expires.90d': 'En 90 días',
  'tokens.expires.1y': 'En 1 año',
  'tokens.expires.never': 'Sin caducidad',
  'connect.claudeAiScope': 'Consejo: crea este token como «Solo publicar». Si la URL se filtra, nadie podrá borrar tus sitios con ella.',

  // ---------- navegador ----------
  'ui.tokens.col.access': 'Acceso',
  'ui.tokens.scope.full': 'Completo',
  'ui.tokens.scope.publish': 'Solo publicar',
  'ui.tokens.expiresOn': 'Caduca el {date}',
  'ui.tokens.noExpiry': 'Sin caducidad',
  'ui.tokens.expired': 'Caducado',
  'ui.profile.saved': 'Perfil actualizado',
  'ui.profile.needPassword': 'Escribe tu contraseña actual para cambiar el email.',
  'ui.users.disabled': 'Desactivado',
  'ui.users.disable': 'Desactivar…',
  'ui.users.enable': 'Reactivar',
  'ui.disableUser.title': '¿Desactivar a {email}?',
  'ui.disableUser.desc': 'No podrá entrar y sus tokens dejarán de funcionar. Sus sitios siguen en línea. Puedes reactivarlo cuando quieras.',
  'ui.disableUser.confirm': 'Desactivar',
  'ui.toast.userDisabled': 'Usuario desactivado',
  'ui.toast.userEnabled': 'Usuario reactivado',

  // ---------- mirage-admin (CLI de recuperación) ----------
  'madmin.help': `mirage-admin — recuperación y mantenimiento (se ejecuta en el servidor, junto a los datos)

Uso: mirage-admin <comando> [opciones]

  reset-password <email> [--password X]  Pone una contraseña nueva (generada si no se indica) y cierra sus sesiones
  create-admin <email> [--password X]    Crea una cuenta de administrador
  enable <email>                         Reactiva una cuenta desactivada
  list-users                             Lista las cuentas
  backup <archivo.tgz>                   Copia consistente: base de datos, sitios, versiones y secreto
  help                                   Muestra esta ayuda

En Docker: docker exec <contenedor> mirage-admin reset-password tu@ejemplo.com`,
  'madmin.unknownCmd': 'Comando desconocido: {cmd}. Ejecuta «mirage-admin help».',
  'madmin.missingArg': 'Falta el argumento: {name}',
  'madmin.userNotFound': 'No hay ningún usuario con el email {email}',
  'madmin.userExists': 'Ya existe un usuario con el email {email} (usa reset-password / enable)',
  'madmin.invalidEmail': 'Email inválido',
  'madmin.passwordTooShort': 'La contraseña debe tener al menos {min} caracteres',
  'madmin.passwordReset': 'Contraseña restablecida para {email}. Se cerraron sus sesiones.',
  'madmin.stillDisabled': 'Ojo: la cuenta está desactivada. Reactívala con: mirage-admin enable {email}',
  'madmin.generated': 'Contraseña nueva (se muestra una sola vez): {password}',
  'madmin.adminCreated': 'Admin creado: {email}',
  'madmin.enabled': 'Cuenta reactivada: {email}',
  'madmin.alreadyEnabled': '{email} ya estaba activa',
  'madmin.col.id': 'ID',
  'madmin.col.email': 'EMAIL',
  'madmin.col.role': 'ROL',
  'madmin.col.status': 'ESTADO',
  'madmin.col.created': 'CREADO',
  'madmin.status.active': 'activo',
  'madmin.status.disabled': 'desactivado',
  'madmin.noUsers': 'No hay usuarios',
  'madmin.backupDone': 'Copia creada: {file} ({size})',
  'madmin.backupFailed': 'No se pudo crear la copia: {error}',
} satisfies Record<keyof typeof en, string>;
