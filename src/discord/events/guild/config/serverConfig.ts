import { EMBED_COLORS, PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';

/**
 * Configuración del servidor para los eventos de Discord
 * -------------------------------------------------------
 * Rellena todos los campos con los IDs reales de tu servidor.
 */
export const SERVER_CONFIG = {
  /**
   * GIF que aparece al fondo del mensaje de bienvenida (se adjunta al mensaje).
   * Ruta relativa a la raíz del proyecto. Vacío = no se muestra.
   */
  WELCOME_BANNER_FILE: 'assets/glow/welcome.gif',

  /**
   * URL de la imagen de banner para compras premium.
   */
  PREMIUM_BANNER_URL: 'https://cdn.discordapp.com/attachments/1444045147401621504/1504787760786182304/e11df407-b46b-487d-b055-a2fdca35f0e5.jpg?ex=6a08424f&is=6a06f0cf&hm=1fb7a079e88d88ef8b4793e7709041c678406603b7879a5a146e02e8f8c4366c&',


  /**
   * Enlaces para los botones de bienvenida.
   */
  LINKS: {
    RULES:          'https://discord.com/channels/810129117260283915/1444045176656892057',
    WEBSITE:        'https://glowhaven.site',
    TOS:            'https://tos.nephra.space/discord/glow',
    PRIVACY_POLICY: 'https://pp.nephra.space/discord/glow',
  },

  /** ID de tu servidor principal */
  GUILD_ID: '810129117260283915',

  /** Canal donde se envían los mensajes de bienvenida */
  WELCOME_CHANNEL_ID: '1444045102371569807',

  /** Canal donde se anuncian las compras de premium */
  PREMIUM_CHANNEL_ID: '1497872788445466786',


  /** Canal donde se envían los mensajes de despedida */
  FAREWELL_CHANNEL_ID: '1480690861024215251',

  /** Rol de miembro asignado en bienvenida y sync masivo */
  MEMBER_ROLE_ID: '1444044478271979692',

  /** Rol de avisos de actualizaciones del bot ($Bot updates), asignado en bienvenida a usuarios no-bot */
  BOT_UPDATES_ROLE_ID: '1577055065192276133',

  /** Colores de acento para los containers (decimal RGB) */
  COLORS: {
    WELCOME: PREMIUM_GOLD, // Dorado de Glow (siempre)
    FAREWELL: 0x747f8d, // Gris neutro
    SUCCESS: EMBED_COLORS.success,
    PREMIUM: EMBED_COLORS.info,
  },

};
