/**
 * TICKET TRANSLATIONS
 * Legacy 11-language tables + builder for all 18 bot UI languages.
 */

import {
  LANGUAGE_LABELS,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from '#helpers/locales/languages.ts';
import { TICKET_TRANSLATION_EXTRAS } from './ticketTranslationExtras.ts';
import { getEmoji } from '#helpers/core/emojis.ts';

function formatTicketPaymentLinks(): string {
  const paypal = getEmoji(null, 'paypal');
  const revolut = getEmoji(null, 'revolut');
  return `${paypal} Paypal https://www.paypal.me/JoseGarciaAre (@JoseGarciaAre)\n${revolut} Revolut https://revolut.me/rosarioare`;
}

export type TicketLang = SupportedLanguage;

export interface TicketTranslation {
  flag: string;
  label: string;
  panelDescription: string;
  panelButton: string;
  topics: {
    premium: string;
    bot_support: string;
    server_issues: string;
    other: string;
  };
  topicDescriptions: {
    premium: string;
    bot_support: string;
    server_issues: string;
    other: string;
  };
  selectPlaceholder: string;
  welcome: {
    title: string;
    description: string;
    topicLabel: string;
    closeButton: string;
  };
  closed: {
    dm: string;
  };
  alreadyOpen: string;
  noPermission: string;
  ticketClosed: string;
  premium: {
    selectPlan: string;
    planPlaceholder: string;
    tierName: string;
    monthSingular: string;
    monthsPlural: string;
    monthDesc: string;
    monthDiscountDesc: string;
    lifetime: string;
    lifetimeDesc: string;
    welcomeTitle: string;
    welcomeDesc: string;
    sendPayment: string;
    staffHelp: string;
    reviewNotice: string;
    paymentLinks: string;
    planLabel: string;
    tierLabel: string;
    webHint: string;
  };
}

type LegacyTicketLang = 'es' | 'es_la' | 'en' | 'fr' | 'pt' | 'pt_br' | 'it' | 'de' | 'tr' | 'ja' | 'zh';

type LegacyPremium = Partial<TicketTranslation['premium']> & {
  yearly?: string;
  yearlyDesc?: string;
  immortal?: string;
  immortalDesc?: string;
};

const LEGACY_TICKET_TRANSLATIONS: Record<LegacyTicketLang, Omit<TicketTranslation, 'premium'> & { premium: LegacyPremium }> = {
  es: {
    flag: '🇪🇸',
    label: 'Español',
    panelDescription: 'Consulta las opciones de soporte disponibles pulsando el botón. Elige el tipo de ayuda que necesitas y serás atendido en tu idioma.',
    panelButton: 'Abrir ticket',
    topics: {
      premium: '⭐ Adquirir Premium',
      bot_support: '🤖 Soporte del Bot',
      server_issues: '🛡️ Problemas del Servidor',
      other: '📝 Otros',
    },
    topicDescriptions: {
      premium: 'Consultas sobre planes premium y pagos',
      bot_support: 'Problemas o preguntas sobre el bot',
      server_issues: 'Reportar problemas del servidor',
      other: 'Cualquier otra consulta',
    },
    selectPlaceholder: 'Elige el tipo de soporte...',
    welcome: {
      title: '¡Ticket creado!',
      description: 'Bienvenid@ al sistema de soporte. ¿En qué podemos ayudarte?\nUn miembro del equipo te atenderá pronto.',
      topicLabel: 'Tópico del ticket',
      closeButton: 'Cerrar ticket (solo staff)',
    },
    closed: {
      dm: 'Tu ticket ha sido cerrado. Si necesitas más ayuda, abre uno nuevo.',
    },
    alreadyOpen: 'Ya tienes un ticket abierto.',
    noPermission: 'Solo el staff puede cerrar tickets.',
    ticketClosed: 'Este ticket ha sido cerrado.',
    premium: {
      selectPlan: 'Elige tu plan de Glow Premium (4€/mes · 20€/año · 35€ De por vida)',
      planPlaceholder: 'Elige una duración...',
      tierName: 'Premium',
      monthSingular: '1 Mes',
      monthsPlural: '{n} Meses',
      monthDesc: '{days} días · {price}€',
      monthDiscountDesc: '{days} días · ahorro 58%',
      lifetime: 'De por vida (Lifetime)',
      lifetimeDesc: 'Acceso permanente para siempre',
      welcomeTitle: 'Ticket de Premium',
      welcomeDesc: 'Has seleccionado **{plan}**. Pulsa uno de los botones de pago de abajo para obtener tu enlace personal (activación automática al instante).',
      sendPayment: 'No hace falta enviar captura: tu Premium se activa solo en cuanto completes el pago.',
      staffHelp: 'Si tienes algún problema o duda, etiqueta a <@&1444044446672093225> y te ayudarán.',
      reviewNotice: 'Esta conversación es revisada por el staff incluso después de cerrar el ticket. Todo queda registrado.',
      paymentLinks: '',
      planLabel: 'Plan seleccionado',
      tierLabel: 'Tier',
      webHint: 'También puedes pagar directamente en **https://glowhaven.site/premium** (Tarjeta, Apple Pay, Google Pay, PayPal o Cripto).',
    },
  },

  es_la: {
    flag: '🌎',
    label: 'Español Latino',
    panelDescription: 'Revisa las opciones de soporte disponibles presionando el botón. Elige el tipo de ayuda que necesitas y te atenderemos en tu idioma.',
    panelButton: 'Abrir ticket',
    topics: {
      premium: '⭐ Adquirir Premium',
      bot_support: '🤖 Soporte del Bot',
      server_issues: '🛡️ Problemas del Servidor',
      other: '📝 Otros',
    },
    topicDescriptions: {
      premium: 'Consultas sobre planes premium y pagos',
      bot_support: 'Problemas o preguntas sobre el bot',
      server_issues: 'Reportar problemas del servidor',
      other: 'Cualquier otra consulta',
    },
    selectPlaceholder: 'Elige el tipo de soporte...',
    welcome: {
      title: '¡Ticket creado!',
      description: 'Bienvenid@ al sistema de soporte. ¿En qué podemos ayudarte?\nUn miembro del equipo te atenderá pronto.',
      topicLabel: 'Tópico del ticket',
      closeButton: 'Cerrar ticket (solo staff)',
    },
    closed: {
      dm: 'Tu ticket fue cerrado. Si necesitas más ayuda, abre uno nuevo.',
    },
    alreadyOpen: 'Ya tienes un ticket abierto.',
    noPermission: 'Solo el staff puede cerrar tickets.',
    ticketClosed: 'Este ticket ha sido cerrado.',
    premium: {
      selectPlan: 'Elige tu plan de Glow Premium (4€/mes · 20€/año · 35€ de por vida)',
      planPlaceholder: 'Elige una duración...',
      tierName: 'Premium',
      monthSingular: '1 Mes',
      monthsPlural: '{n} Meses',
      monthDesc: '{days} días · {price}€',
      monthDiscountDesc: '{days} días · {price}€ (-58% anual)',
      lifetime: 'De por vida (Lifetime)',
      lifetimeDesc: 'Permanente · {price}€ (pago único)',
      welcomeTitle: 'Ticket de Premium',
      welcomeDesc: 'Has seleccionado **{plan}**. Usa los botones de abajo para generar tu enlace de pago seguro; el Premium se activa automáticamente.',
      sendPayment: 'No hace falta enviar captura: tu Premium se activa solo en cuanto completes el pago.',
      staffHelp: 'Si tienes algún problema o duda, etiqueta a <@&1444044446672093225> y te ayudarán.',
      reviewNotice: 'Esta conversación es revisada por el staff incluso después de cerrar el ticket. Todo queda registrado.',
      paymentLinks: '',
      planLabel: 'Plan seleccionado',
      tierLabel: 'Tier',
      webHint: 'También puedes pagar con tarjeta, Apple Pay, Google Pay, PayPal o Cripto en **https://glowhaven.site/premium**.',
    },
  },

  en: {
    flag: '🇺🇸',
    label: 'English',
    panelDescription: 'Check the available support options by pressing the button. Choose the type of help you need and you will be assisted in your language.',
    panelButton: 'Open ticket',
    topics: {
      premium: '⭐ Get Premium',
      bot_support: '🤖 Bot Support',
      server_issues: '🛡️ Server Issues',
      other: '📝 Other',
    },
    topicDescriptions: {
      premium: 'Questions about premium plans and payments',
      bot_support: 'Issues or questions about the bot',
      server_issues: 'Report server problems',
      other: 'Any other inquiry',
    },
    selectPlaceholder: 'Choose the type of support...',
    welcome: {
      title: 'Ticket Created!',
      description: 'Welcome to the support system. How can we help you?\nA team member will assist you shortly.',
      topicLabel: 'Ticket Topic',
      closeButton: 'Close ticket (staff only)',
    },
    closed: {
      dm: 'Your ticket has been closed. If you need further assistance, open a new one.',
    },
    alreadyOpen: 'You already have an open ticket.',
    noPermission: 'Only staff members can close tickets.',
    ticketClosed: 'This ticket has been closed.',
    premium: {
      selectPlan: 'Choose your Glow Premium plan (€4/mo · €20/year · €35 Lifetime)',
      planPlaceholder: 'Choose a duration...',
      tierName: 'Premium',
      monthSingular: '1 Month',
      monthsPlural: '{n} Months',
      monthDesc: '{days} days · {price}€',
      monthDiscountDesc: '{days} days · save 58%',
      lifetime: 'Lifetime',
      lifetimeDesc: 'Permanent access forever',
      welcomeTitle: 'Premium Ticket',
      welcomeDesc: 'You selected **{plan}**. Click one of the payment buttons below to get your personal checkout link (instant automatic activation).',
      sendPayment: 'No screenshot needed. Premium activates automatically as soon as your payment completes.',
      staffHelp: 'If you have any issues or questions, tag <@&1444044446672093225> and they will help you.',
      reviewNotice: 'This conversation is reviewed by staff even after the ticket is closed. Everything is recorded.',
      paymentLinks: '',
      planLabel: 'Selected plan',
      tierLabel: 'Tier',
      webHint: 'You can also pay directly at **https://glowhaven.site/premium** (Card, Apple Pay, Google Pay, PayPal, or Crypto).',
    },
  },

  fr: {
    flag: '🇫🇷',
    label: 'Français',
    panelDescription: 'Consultez les options de support disponibles en appuyant sur le bouton. Choisissez le type d\'aide dont vous avez besoin et vous serez assisté dans votre langue.',
    panelButton: 'Ouvrir un ticket',
    topics: {
      premium: '⭐ Obtenir Premium',
      bot_support: '🤖 Support du Bot',
      server_issues: '🛡️ Problèmes du Serveur',
      other: '📝 Autre',
    },
    topicDescriptions: {
      premium: 'Questions sur les plans premium et les paiements',
      bot_support: 'Problèmes ou questions sur le bot',
      server_issues: 'Signaler des problèmes du serveur',
      other: 'Toute autre demande',
    },
    selectPlaceholder: 'Choisissez le type de support...',
    welcome: {
      title: 'Ticket créé !',
      description: 'Bienvenue dans le système de support. Comment pouvons-nous vous aider ?\nUn membre de l\'équipe vous assistera bientôt.',
      topicLabel: 'Sujet du ticket',
      closeButton: 'Fermer le ticket (staff uniquement)',
    },
    closed: {
      dm: 'Votre ticket a été fermé. Si vous avez besoin d\'aide supplémentaire, ouvrez-en un nouveau.',
    },
    alreadyOpen: 'Vous avez déjà un ticket ouvert.',
    noPermission: 'Seul le staff peut fermer les tickets.',
    ticketClosed: 'Ce ticket a été fermé.',
    premium: {
      selectPlan: 'Choisis ta formule Glow Premium (4€/mois · 20€/an · 35€ À vie)',
      planPlaceholder: 'Choisissez une durée...',
      tierName: 'Premium',
      monthSingular: '1 Mois',
      monthsPlural: '{n} Mois',
      monthDesc: '{days} jours · {price}€',
      monthDiscountDesc: '{days} jours · −58 %',
      lifetime: 'À vie (Lifetime)',
      lifetimeDesc: 'Accès permanent pour toujours',
      welcomeTitle: 'Ticket Premium',
      welcomeDesc: 'Tu as choisi **{plan}**. Clique sur un bouton de paiement ci-dessous pour obtenir ton lien personnel (activation automatique instantanée).',
      sendPayment: 'Aucune capture nécessaire. Premium s’active automatiquement dès le paiement confirmé.',
      staffHelp: 'Si vous avez un problème ou une question, mentionnez <@&1444044446672093225> et ils vous aideront.',
      reviewNotice: 'Cette conversation est examinée par le staff même après la fermeture du ticket. Tout est enregistré.',
      paymentLinks: '',
      planLabel: 'Plan sélectionné',
      tierLabel: 'Tier',
      webHint: 'Tu peux aussi payer directement sur **https://glowhaven.site/premium** (Carte, Apple Pay, Google Pay, PayPal ou Crypto).',
    },
  },

  pt: {
    flag: '🇵🇹',
    label: 'Português',
    panelDescription: 'Consulte as opções de suporte disponíveis clicando no botão. Escolha o tipo de ajuda que precisa e será atendido no seu idioma.',
    panelButton: 'Abrir ticket',
    topics: {
      premium: '⭐ Adquirir Premium',
      bot_support: '🤖 Suporte do Bot',
      server_issues: '🛡️ Problemas do Servidor',
      other: '📝 Outro',
    },
    topicDescriptions: {
      premium: 'Questões sobre planos premium e pagamentos',
      bot_support: 'Problemas ou perguntas sobre o bot',
      server_issues: 'Reportar problemas do servidor',
      other: 'Qualquer outra questão',
    },
    selectPlaceholder: 'Escolha o tipo de suporte...',
    welcome: {
      title: 'Ticket criado!',
      description: 'Bem-vindo ao sistema de suporte. Como podemos ajudá-lo?\nUm membro da equipa irá atendê-lo em breve.',
      topicLabel: 'Tópico do ticket',
      closeButton: 'Fechar ticket (apenas staff)',
    },
    closed: {
      dm: 'O seu ticket foi fechado. Se precisar de mais ajuda, abra um novo.',
    },
    alreadyOpen: 'Já tem um ticket aberto.',
    noPermission: 'Apenas o staff pode fechar tickets.',
    ticketClosed: 'Este ticket foi fechado.',
    premium: {
      selectPlan: 'Escolha o seu plano Glow Premium (4€/mês · 20€/ano · 35€ Vitalício)',
      planPlaceholder: 'Escolha uma duração...',
      tierName: 'Premium',
      monthSingular: '1 Mês',
      monthsPlural: '{n} Meses',
      monthDesc: '{days} dias · {price}€',
      monthDiscountDesc: '{days} dias · {price}€ (-58% anual)',
      lifetime: 'Vitalício (Lifetime)',
      lifetimeDesc: 'Permanente · {price}€ (pagamento único)',
      welcomeTitle: 'Ticket Premium',
      welcomeDesc: 'Selecionou **{plan}**. Utilize os botões abaixo para gerar a sua ligação de pagamento seguro. O Premium ativa automaticamente.',
      sendPayment: 'Não é necessário enviar comprovativo. O Premium ativa-se automaticamente após o pagamento.',
      staffHelp: 'Se tiver algum problema ou dúvida, mencione <@&1444044446672093225> e eles irão ajudá-lo.',
      reviewNotice: 'Esta conversa é revista pelo staff mesmo após o encerramento do ticket. Tudo fica registado.',
      paymentLinks: '',
      planLabel: 'Plano selecionado',
      tierLabel: 'Tier',
      webHint: 'Também pode pagar com Cartão, Apple Pay, Google Pay, PayPal ou Cripto em **https://glowhaven.site/premium**.',
    },
  },

  pt_br: {
    flag: '🇧🇷',
    label: 'Português Brasil',
    panelDescription: 'Confira as opções de suporte disponíveis clicando no botão. Escolha o tipo de ajuda que precisa e você será atendido no seu idioma.',
    panelButton: 'Abrir ticket',
    topics: {
      premium: '⭐ Adquirir Premium',
      bot_support: '🤖 Suporte do Bot',
      server_issues: '🛡️ Problemas do Servidor',
      other: '📝 Outro',
    },
    topicDescriptions: {
      premium: 'Dúvidas sobre planos premium e pagamentos',
      bot_support: 'Problemas ou dúvidas sobre o bot',
      server_issues: 'Reportar problemas do servidor',
      other: 'Qualquer outra dúvida',
    },
    selectPlaceholder: 'Escolha o tipo de suporte...',
    welcome: {
      title: 'Ticket criado!',
      description: 'Bem-vindo ao sistema de suporte. Como podemos te ajudar?\nUm membro da equipe vai te atender em breve.',
      topicLabel: 'Tópico do ticket',
      closeButton: 'Fechar ticket (apenas staff)',
    },
    closed: {
      dm: 'Seu ticket foi fechado. Se precisar de mais ajuda, abra um novo.',
    },
    alreadyOpen: 'Você já tem um ticket aberto.',
    noPermission: 'Apenas o staff pode fechar tickets.',
    ticketClosed: 'Este ticket foi fechado.',
    premium: {
      selectPlan: 'Escolha seu plano Glow Premium (4€/mês · 20€/ano · 35€ Vitalício)',
      planPlaceholder: 'Escolha uma duração...',
      tierName: 'Premium',
      monthSingular: '1 Mês',
      monthsPlural: '{n} Meses',
      monthDesc: '{days} dias · {price}€',
      monthDiscountDesc: '{days} dias · {price}€ (-58% anual)',
      lifetime: 'Vitalício (Lifetime)',
      lifetimeDesc: 'Permanente · {price}€ (pagamento único)',
      welcomeTitle: 'Ticket Premium',
      welcomeDesc: 'Você selecionou **{plan}**. Use os botões abaixo para gerar seu link de pagamento seguro. O Premium ativa automaticamente.',
      sendPayment: 'Não precisa enviar comprovante. O Premium ativa automaticamente após o pagamento.',
      staffHelp: 'Se tiver algum problema ou dúvida, mencione <@&1444044446672093225> e eles vão te ajudar.',
      reviewNotice: 'Esta conversa é revisada pelo staff mesmo após o fechamento do ticket. Tudo fica registrado.',
      paymentLinks: '',
      planLabel: 'Plano selecionado',
      tierLabel: 'Tier',
      webHint: 'Você também pode pagar com Cartão, Apple Pay, Google Pay, PayPal ou Cripto em **https://glowhaven.site/premium**.',
    },
  },

  it: {
    flag: '🇮🇹',
    label: 'Italiano',
    panelDescription: 'Controlla le opzioni di supporto disponibili premendo il pulsante. Scegli il tipo di aiuto di cui hai bisogno e verrai assistito nella tua lingua.',
    panelButton: 'Apri ticket',
    topics: {
      premium: '⭐ Acquista Premium',
      bot_support: '🤖 Supporto Bot',
      server_issues: '🛡️ Problemi del Server',
      other: '📝 Altro',
    },
    topicDescriptions: {
      premium: 'Domande sui piani premium e pagamenti',
      bot_support: 'Problemi o domande sul bot',
      server_issues: 'Segnalare problemi del server',
      other: 'Qualsiasi altra richiesta',
    },
    selectPlaceholder: 'Scegli il tipo di supporto...',
    welcome: {
      title: 'Ticket creato!',
      description: 'Benvenuto nel sistema di supporto. Come possiamo aiutarti?\nUn membro del team ti assisterà a breve.',
      topicLabel: 'Argomento del ticket',
      closeButton: 'Chiudi ticket (solo staff)',
    },
    closed: {
      dm: 'Il tuo ticket è stato chiuso. Se hai bisogno di ulteriore aiuto, aprine uno nuovo.',
    },
    alreadyOpen: 'Hai già un ticket aperto.',
    noPermission: 'Solo lo staff può chiudere i ticket.',
    ticketClosed: 'Questo ticket è stato chiuso.',
    premium: {
      selectPlan: 'Scegli il tuo piano Glow Premium (4€/mese · 20€/anno · 35€ A vita)',
      planPlaceholder: 'Scegli una durata...',
      tierName: 'Premium',
      monthSingular: '1 Mese',
      monthsPlural: '{n} Mesi',
      monthDesc: '{days} giorni · {price}€',
      monthDiscountDesc: '{days} giorni · −58%',
      lifetime: 'A vita (Lifetime)',
      lifetimeDesc: 'Accesso permanente per sempre',
      welcomeTitle: 'Ticket Premium',
      welcomeDesc: 'Hai selezionato **{plan}**. Premi uno dei pulsanti di pagamento qui sotto per ottenere il tuo link personale (attivazione automatica).',
      sendPayment: 'Nessuno screenshot necessario. Premium si attiva automaticamente al pagamento.',
      staffHelp: 'Se hai problemi o domande, menziona <@&1444044446672093225> e ti aiuteranno.',
      reviewNotice: 'Questa conversazione viene esaminata dallo staff anche dopo la chiusura del ticket. Tutto viene registrato.',
      paymentLinks: '',
      planLabel: 'Piano selezionato',
      tierLabel: 'Tier',
      webHint: 'Puoi anche pagare direttamente su **https://glowhaven.site/premium** (Carta, Apple Pay, Google Pay, PayPal o Cripto).',
    },
  },

  de: {
    flag: '🇩🇪',
    label: 'Deutsch',
    panelDescription: 'Überprüfe die verfügbaren Support-Optionen, indem du auf den Button klickst. Wähle die Art der Hilfe, die du benötigst, und du wirst in deiner Sprache unterstützt.',
    panelButton: 'Ticket öffnen',
    topics: {
      premium: '⭐ Premium erwerben',
      bot_support: '🤖 Bot-Support',
      server_issues: '🛡️ Server-Probleme',
      other: '📝 Sonstiges',
    },
    topicDescriptions: {
      premium: 'Fragen zu Premium-Plänen und Zahlungen',
      bot_support: 'Probleme oder Fragen zum Bot',
      server_issues: 'Server-Probleme melden',
      other: 'Jede andere Anfrage',
    },
    selectPlaceholder: 'Wähle die Art des Supports...',
    welcome: {
      title: 'Ticket erstellt!',
      description: 'Willkommen im Support-System. Wie können wir dir helfen?\nEin Teammitglied wird sich in Kürze um dich kümmern.',
      topicLabel: 'Ticket-Thema',
      closeButton: 'Ticket schließen (nur Staff)',
    },
    closed: {
      dm: 'Dein Ticket wurde geschlossen. Wenn du weitere Hilfe benötigst, öffne ein neues.',
    },
    alreadyOpen: 'Du hast bereits ein offenes Ticket.',
    noPermission: 'Nur Staff-Mitglieder können Tickets schließen.',
    ticketClosed: 'Dieses Ticket wurde geschlossen.',
    premium: {
      selectPlan: 'Wähle deinen Glow Premium Plan (4€/Mon. · 20€/Jahr · 35€ Lebenslang)',
      planPlaceholder: 'Laufzeit wählen...',
      tierName: 'Premium',
      monthSingular: '1 Monat',
      monthsPlural: '{n} Monate',
      monthDesc: '{days} Tage · {price}€',
      monthDiscountDesc: '{days} Tage · 58% Rabatt',
      lifetime: 'Lebenslang (Lifetime)',
      lifetimeDesc: 'Dauerhafter Zugang für immer',
      welcomeTitle: 'Premium-Ticket',
      welcomeDesc: 'Du hast **{plan}** gewählt. Klicke unten auf eine Zahlungsmethode für deinen persönlichen Zahlungslink (automatische Aktivierung).',
      sendPayment: 'Kein Screenshot nötig. Premium wird nach der Zahlung automatisch aktiviert.',
      staffHelp: 'Bei Problemen oder Fragen, erwähne <@&1444044446672093225> und sie werden dir helfen.',
      reviewNotice: 'Diese Unterhaltung wird vom Staff überprüft, auch nach Schließung des Tickets. Alles wird aufgezeichnet.',
      paymentLinks: '',
      planLabel: 'Ausgewählter Plan',
      tierLabel: 'Tier',
      webHint: 'Du kannst auch direkt auf **https://glowhaven.site/premium** bezahlen (Karte, Apple Pay, Google Pay, PayPal oder Krypto).',
    },
  },

  tr: {
    flag: '🇹🇷',
    label: 'Türkçe',
    panelDescription: 'Butona basarak mevcut destek seçeneklerini kontrol edin. İhtiyacınız olan yardım türünü seçin ve kendi dilinizde destek alın.',
    panelButton: 'Ticket aç',
    topics: {
      premium: '⭐ Premium Al',
      bot_support: '🤖 Bot Desteği',
      server_issues: '🛡️ Sunucu Sorunları',
      other: '📝 Diğer',
    },
    topicDescriptions: {
      premium: 'Premium planlar ve ödemeler hakkında sorular',
      bot_support: 'Bot ile ilgili sorunlar veya sorular',
      server_issues: 'Sunucu sorunlarını bildir',
      other: 'Diğer herhangi bir soru',
    },
    selectPlaceholder: 'Destek türünü seçin...',
    welcome: {
      title: 'Ticket oluşturuldu!',
      description: 'Destek sistemine hoş geldiniz. Size nasıl yardımcı olabiliriz?\nBir ekip üyesi en kısa sürede size yardımcı olacaktır.',
      topicLabel: 'Ticket Konusu',
      closeButton: 'Ticket kapat (sadece yetkili)',
    },
    closed: {
      dm: 'Ticket\'ınız kapatıldı. Daha fazla yardıma ihtiyacınız varsa yeni bir ticket açın.',
    },
    alreadyOpen: 'Zaten açık bir ticket\'ınız var.',
    noPermission: 'Sadece yetkililer ticket kapatabilir.',
    ticketClosed: 'Bu ticket kapatıldı.',
    premium: {
      selectPlan: 'Glow Premium planını seç (4€/ay · 20€/yıl · 35€ Ömür boyu)',
      planPlaceholder: 'Süre seçin...',
      tierName: 'Premium',
      monthSingular: '1 Ay',
      monthsPlural: '{n} Ay',
      monthDesc: '{days} gün · {price}€',
      monthDiscountDesc: '{days} gün · %58 indirim',
      lifetime: 'Ömür Boyu (Lifetime)',
      lifetimeDesc: 'Sonsuza dek kalıcı erişim',
      welcomeTitle: 'Premium Ticket',
      welcomeDesc: '**{plan}** seçtin. Kişisel ödeme bağlantın için aşağıdaki ödeme butonlarından birine tıkla (otomatik aktivasyon).',
      sendPayment: 'Ekran görüntüsü gerekmez. Ödeme tamamlandığında Premium otomatik aktif olur.',
      staffHelp: 'Herhangi bir sorun veya sorunuz varsa, <@&1444044446672093225> etiketleyin ve size yardımcı olacaklar.',
      reviewNotice: 'Bu konuşma, ticket kapatıldıktan sonra bile staff tarafından incelenir. Her şey kaydedilir.',
      paymentLinks: '',
      planLabel: 'Seçilen plan',
      tierLabel: 'Tier',
      webHint: '**https://glowhaven.site/premium** üzerinden de ödeyebilirsin (Kart, Apple Pay, Google Pay, PayPal veya Kripto).',
    },
  },

  ja: {
    flag: '🇯🇵',
    label: '日本語',
    panelDescription: 'ボタンを押して利用可能なサポートオプションを確認してください。必要なヘルプの種類を選択すると、あなたの言語でサポートを受けられます。',
    panelButton: 'チケットを開く',
    topics: {
      premium: '⭐ プレミアム取得',
      bot_support: '🤖 ボットサポート',
      server_issues: '🛡️ サーバーの問題',
      other: '📝 その他',
    },
    topicDescriptions: {
      premium: 'プレミアムプランと支払いに関する質問',
      bot_support: 'ボットに関する問題や質問',
      server_issues: 'サーバーの問題を報告',
      other: 'その他のお問い合わせ',
    },
    selectPlaceholder: 'サポートの種類を選択...',
    welcome: {
      title: 'チケット作成完了！',
      description: 'サポートシステムへようこそ。どのようにお手伝いできますか？\nチームメンバーがまもなく対応いたします。',
      topicLabel: 'チケットトピック',
      closeButton: 'チケットを閉じる（スタッフのみ）',
    },
    closed: {
      dm: 'チケットが閉じられました。さらにサポートが必要な場合は、新しいチケットを開いてください。',
    },
    alreadyOpen: 'すでに開いているチケットがあります。',
    noPermission: 'スタッフのみがチケットを閉じることができます。',
    ticketClosed: 'このチケットは閉じられました。',
    premium: {
      selectPlan: 'Glow Premium プランを選択 (€4/月 · €20/年 · €35 永久)',
      planPlaceholder: '期間を選択...',
      tierName: 'Premium',
      monthSingular: '1か月',
      monthsPlural: '{n}か月',
      monthDesc: '{days}日間 · {price}€',
      monthDiscountDesc: '{days}日間 · 58%OFF',
      lifetime: '永久 (Lifetime)',
      lifetimeDesc: '永久アクセス',
      welcomeTitle: 'プレミアムチケット',
      welcomeDesc: '**{plan}** を選択しました。下の支払いボタンから専用決済リンクを取得してください（即時自動有効化）。',
      sendPayment: 'スクリーンショットは不要です。支払い完了後に自動で有効化されます。',
      staffHelp: '問題や質問がある場合は、<@&1444044446672093225> をメンションしてください。サポートいたします。',
      reviewNotice: 'この会話はチケットが閉じられた後もスタッフによって確認されます。すべて記録されています。',
      paymentLinks: '',
      planLabel: '選択されたプラン',
      tierLabel: 'Tier',
      webHint: '**https://glowhaven.site/premium** でも直接お支払いいただけます（カード・Apple Pay・Google Pay・PayPal・暗号資産）。',
    },
  },

  zh: {
    flag: '🇨🇳',
    label: '简体中文',
    panelDescription: '点击按钮查看可用的支持选项。选择您需要的帮助类型，我们将以您的语言为您提供服务。',
    panelButton: '开启工单',
    topics: {
      premium: '⭐ 获取高级版',
      bot_support: '🤖 机器人支持',
      server_issues: '🛡️ 服务器问题',
      other: '📝 其他',
    },
    topicDescriptions: {
      premium: '关于高级计划和付款的问题',
      bot_support: '关于机器人的问题或疑问',
      server_issues: '报告服务器问题',
      other: '任何其他咨询',
    },
    selectPlaceholder: '选择支持类型...',
    welcome: {
      title: '工单已创建！',
      description: '欢迎来到支持系统。我们能为您做什么？\n团队成员将很快为您提供帮助。',
      topicLabel: '工单主题',
      closeButton: '关闭工单（仅限工作人员）',
    },
    closed: {
      dm: '您的工单已关闭。如需更多帮助，请开启新工单。',
    },
    alreadyOpen: '您已有一个打开的工单。',
    noPermission: '只有工作人员可以关闭工单。',
    ticketClosed: '此工单已关闭。',
    premium: {
      selectPlan: '选择 Glow Premium 方案（月付 4€ · 年付 20€ · 终身 35€）',
      planPlaceholder: '选择时长...',
      tierName: 'Premium',
      monthSingular: '1 个月',
      monthsPlural: '{n} 个月',
      monthDesc: '{days} 天 · {price}€',
      monthDiscountDesc: '{days} 天 · {price}€（年付立省 58%）',
      lifetime: '终身 (Lifetime)',
      lifetimeDesc: '永久有效 · {price}€（一次性付款）',
      welcomeTitle: '高级工单',
      welcomeDesc: '您已选择 **{plan}**。点击下方按钮生成专属安全支付链接，付款完成后 Premium 将自动激活。',
      sendPayment: '无需发送截图，付款完成后 Premium 将立即自动生效。',
      staffHelp: '如有任何问题，请提及 <@&1444044446672093225>，他们会帮助您。',
      reviewNotice: '即使工单关闭后，此对话仍会被工作人员审核。所有内容均有记录。',
      paymentLinks: '',
      planLabel: '已选计划',
      tierLabel: '等级',
      webHint: '也可以在 **https://glowhaven.site/premium** 使用银行卡、Apple Pay、Google Pay、PayPal 或加密货币付款。',
    },
  },
};

const TICKET_FLAGS: Record<SupportedLanguage, string> = {
  en: '🇺🇸',
  es: '🇪🇸',
  'es-419': '🌎',
  de: '🇩🇪',
  fr: '🇫🇷',
  it: '🇮🇹',
  'pt-BR': '🇧🇷',
  pl: '🇵🇱',
  ru: '🇷🇺',
  tr: '🇹🇷',
  ja: '🇯🇵',
  ko: '🇰🇷',
  'zh-Hans': '🇨🇳',
  'zh-Hant': '🇹🇼',
  id: '🇮🇩',
  vi: '🇻🇳',
  th: '🇹🇭',
  ar: '🇸🇦',
};

const LEGACY_TO_SUPPORTED: Partial<Record<LegacyTicketLang, SupportedLanguage>> = {
  en: 'en',
  es: 'es',
  es_la: 'es-419',
  fr: 'fr',
  pt_br: 'pt-BR',
  it: 'it',
  de: 'de',
  tr: 'tr',
  ja: 'ja',
  zh: 'zh-Hans',
};

function normalizePremium(p: LegacyPremium): TicketTranslation['premium'] {
  return {
    selectPlan: p.selectPlan ?? 'Choose your Glow Premium plan (€4/mo · €20/yr · €35 Lifetime)',
    planPlaceholder: p.planPlaceholder ?? 'Choose a duration...',
    tierName: p.tierName ?? 'Premium',
    monthSingular: p.monthSingular ?? '1 Month',
    monthsPlural: p.monthsPlural ?? '{n} Months',
    monthDesc: p.monthDesc ?? '{days} days · {price}€',
    monthDiscountDesc: p.monthDiscountDesc ?? '{days} days · {price}€ (-58% annual)',
    lifetime: p.lifetime ?? p.immortal ?? 'Lifetime',
    lifetimeDesc: p.lifetimeDesc ?? p.immortalDesc ?? 'Permanent · {price}€ (one-time payment)',
    welcomeTitle: p.welcomeTitle ?? 'Premium Ticket',
    welcomeDesc: p.welcomeDesc ?? 'You selected **{plan}**. Use the buttons below to generate your secure payment link. Premium activates automatically.',
    sendPayment: p.sendPayment ?? 'No screenshot needed. Premium activates automatically as soon as your payment completes.',
    staffHelp: p.staffHelp ?? 'If you need help, mention staff.',
    reviewNotice: p.reviewNotice ?? 'This conversation is reviewed by staff even after the ticket is closed.',
    get paymentLinks() {
      return formatTicketPaymentLinks();
    },
    planLabel: p.planLabel ?? 'Selected plan',
    tierLabel: p.tierLabel ?? 'Tier',
    webHint: p.webHint ?? 'You can also pay with Card, Apple Pay, Google Pay, PayPal, or Crypto at **https://glowhaven.site/premium**.',
  };
}

function fromLegacy(entry: (typeof LEGACY_TICKET_TRANSLATIONS)[LegacyTicketLang], lang: SupportedLanguage): TicketTranslation {
  return {
    ...entry,
    flag: TICKET_FLAGS[lang],
    label: LANGUAGE_LABELS[lang],
    premium: normalizePremium(entry.premium),
  };
}

function buildTicketTranslations(): Record<SupportedLanguage, TicketTranslation> {
  const out = {} as Record<SupportedLanguage, TicketTranslation>;
  const enLegacy = LEGACY_TICKET_TRANSLATIONS.en;

  for (const lang of SUPPORTED_LANGUAGES) {
    const legacyKey = Object.entries(LEGACY_TO_SUPPORTED).find(([, v]) => v === lang)?.[0] as LegacyTicketLang | undefined;
    const base = legacyKey ? LEGACY_TICKET_TRANSLATIONS[legacyKey] : enLegacy;
    const extra = TICKET_TRANSLATION_EXTRAS[lang];
    const merged = extra
      ? {
          ...base,
          ...extra,
          topics: { ...base.topics, ...extra.topics },
          topicDescriptions: { ...base.topicDescriptions, ...extra.topicDescriptions },
          welcome: { ...base.welcome, ...extra.welcome },
          closed: { ...base.closed, ...extra.closed },
          premium: normalizePremium({ ...base.premium, ...extra.premium }),
        }
      : fromLegacy(base, lang);
    out[lang] = {
      ...merged,
      flag: TICKET_FLAGS[lang],
      label: LANGUAGE_LABELS[lang],
    };
  }

  return out;
}

export const TICKET_TRANSLATIONS: Record<TicketLang, TicketTranslation> = buildTicketTranslations();

export const TOPIC_LABELS: Record<string, string> = {
  premium: 'Premium',
  bot_support: 'Bot Support',
  server_issues: 'Server Issues',
  other: 'Other',
};
