'use strict'

const cfg = require('./config')

// Conversational flows: 6 = devis (quote request for a counsellor to price),
// 7 = sinistre (loss declaration recorded for AGC), Espace Clients (private
// contracts — she asks the city like a person).

const crypto = require('crypto')
const knowledge = require('./knowledge')

function ref(prefix) {
  const year = new Date().getFullYear()
  const n = crypto.randomInt(1000, 10000)
  return `${prefix}-${year}-${n}`
}

const FLOW_DEFS = {
  devis: {
    steps: ['product', 'name', 'phone', 'city', 'notes'],
    doneRef: 'DEV',
    prompts: {
      product: {
        fr: 'Avec plaisir 🙂 Pour quel type d’assurance souhaitez-vous le devis ? *(auto, santé, voyage, MRH, transport, RC…)*',
        en: 'Happy to help 🙂 Which type of insurance is the quote for? *(motor, health, travel, home MRH, transport, RC…)*',
      },
      name: {
        fr: 'Merci 🙂 Votre nom et prénom, s’il vous plaît ?',
        en: 'Thank you 🙂 Your first and last name, please?',
      },
      phone: {
        fr: 'Votre numéro de téléphone ou WhatsApp 📱 (pour que le conseiller vous joigne — ou tapez *passer*)',
        en: 'Your phone or WhatsApp number 📱 (so the counsellor can reach you — or type *skip*)',
      },
      city: {
        fr: 'Et dans quelle ville êtes-vous ? 🏙️',
        en: 'And which city are you in? 🏙️',
      },
      notes: {
        fr: 'Un détail utile ? *(véhicule, âges, surface…)* — ou tapez *passer* ⏭️',
        en: 'Any useful detail? *(vehicle, ages, surface…)* — or type *skip* ⏭️',
      },
    },
    done: {
      fr: (r) =>
        `C’est noté ✅\n\nVotre demande de devis est enregistrée sous la référence *${r}* et transmise aux conseillers AGC. Un conseiller vous recontacte rapidement pour le tarif exact 🌟\n\n${handover('fr', r)}`,
      en: (r) =>
        `All set ✅\n\nYour quote request is recorded as *${r}* and sent to the AGC counsellors. A counsellor will contact you shortly for the exact price 🌟\n\n${handover('en', r)}`,
    },
  },
  sinistre: {
    steps: ['description', 'phone', 'city', 'policy'],
    doneRef: 'SIN',
    prompts: {
      description: {
        fr: 'Je suis désolée que cela vous arrive 🙏 Décrivez le sinistre en quelques mots *(quoi, quand, où)* :',
        en: 'I’m sorry this happened to you 🙏 Please describe the loss in a few words *(what, when, where)*:',
      },
      phone: {
        fr: 'Votre numéro de téléphone ou WhatsApp 📱 *(ou tapez *passer*)*',
        en: 'Your phone or WhatsApp number 📱 *(or type *skip*)*',
      },
      city: {
        fr: 'Dans quelle ville ? 🏙️ *(ou tapez *passer*)*',
        en: 'Which city? 🏙️ *(or type *skip*)*',
      },
      policy: {
        fr: 'Avez-vous un numéro de contrat AGC ? *(sinon tapez *passer*)*',
        en: 'Do you have an AGC policy number? *(otherwise type *skip*)*',
      },
    },
    done: {
      fr: (r) =>
        `C’est enregistré ✅\n\nVotre déclaration est transmise à AGC sous la référence *${r}*. Un conseiller vous contacte pour la suite de la prise en charge. Courage à vous 🤝\n\n${handover('fr', r)}`,
      en: (r) =>
        `It’s recorded ✅\n\nYour declaration has been forwarded to AGC under reference *${r}*. A counsellor will contact you to take it from there. Hang in there 🤝\n\n${handover('en', r)}`,
    },
  },
  espace: {
    steps: ['city'],
    prompts: {
      city: {
        fr: 'Avec plaisir 🙂 Dans quelle ville êtes-vous ? Je vous oriente vers le bon Espace Clients 📍',
        en: 'Of course 🙂 Which city are you in? I’ll point you to the right Espace Clients 📍',
      },
    },
  },
}

const SKIP_WORDS = new Set(['passer', 'skip', 'next', 'suivant', 'rien', 'none', 'non', 'no', 'sans'])

function startFlow(type, data = {}) {
  const def = FLOW_DEFS[type]
  if (!def) return null
  const flow = { type, step: 0, data: { ...data } }
  // skip steps already prefilled
  while (flow.step < def.steps.length && flow.data[def.steps[flow.step]] != null) flow.step++
  return { flow, firstPrompt: currentPrompt(flow, 'fr') }
}

function currentPrompt(flow, lang) {
  const def = FLOW_DEFS[flow.type]
  if (flow.step >= def.steps.length) return null
  const step = def.steps[flow.step]
  return def.prompts[step][lang !== 'en' ? 'fr' : 'en']
}

/** The customer may answer in English (« health », « motor »): AGC reads French. */
const PRODUCT_FR = {
  motor: 'Automobile', car: 'Automobile', vehicle: 'Automobile', auto: 'Automobile',
  health: 'Santé', medical: 'Santé', 'health care': 'Santé',
  travel: 'Voyage', trip: 'Voyage',
  'home mrh': 'MRH Habitation', home: 'MRH Habitation', house: 'MRH Habitation', property: 'MRH Habitation', mrh: 'MRH Habitation',
  transport: 'Transport', 'cargo': 'Transport',
  'rc': 'Responsabilité Civile', 'liability': 'Responsabilité Civile',
}
function normalizeProduct(value) {
  const v = String(value || '').trim()
  const hit = PRODUCT_FR[v.toLowerCase()]
  return hit || v
}

/* ------------------------------------------------------------------ handover */

/**
 * The closing line of every request, whatever the channel:
 * WhatsApp for photos and voice notes, the phone for a human being.
 */
function handover(lang, ref) {
  const fr = lang !== 'en'
  const opener = fr
    ? `Bonjour ASSIAA 👋 Je viens de ${cfg.CHANNEL === 'web' ? 'votre site' : 'Messenger'}. Ma demande : ${ref || ''}`
    : `Hello ASSIAA 👋 I'm coming from ${cfg.CHANNEL === 'web' ? 'your website' : 'Messenger'}. My request: ${ref || ''}`
  const wa = `https://wa.me/${cfg.ASSIAA_WHATSAPP}?text=${encodeURIComponent(opener.trim())}`
  if (cfg.CHANNEL === 'whatsapp') {
    return fr
      ? `📎 Vous pouvez compléter ici : envoyez-moi une *photo* ou une *note vocale*, je la lis.\n☎️ Besoin d'un conseiller humain ? Appelez le ${cfg.HUMAN_PHONE} (${cfg.HUMAN_HOURS_FR}). Sur WhatsApp, c'est moi qui réponds : écrit, vocal et photo.`
      : `📎 You can add details right here: send me a *photo* or a *voice note*, I can read them.\n☎️ To speak to a human advisor, call ${cfg.HUMAN_PHONE} — I answer here by text, voice note and photo.`
  }
  if (cfg.CHANNEL === 'messenger') {
    return fr
      ? `📎 Pour m'envoyer une photo ou une note vocale, continuez avec moi sur WhatsApp : ${wa}\n   (votre demande y est déjà écrite, appuyez simplement sur envoyer)\n☎️ Besoin d'un conseiller humain ? Appelez le ${cfg.HUMAN_PHONE} (${cfg.HUMAN_HOURS_FR}). Sur WhatsApp, c'est moi qui réponds : écrit, vocal et photo.`
      : `📎 To send me a photo or a voice note, continue with me on WhatsApp: ${wa}\n   (your request is already written, just press send)\n☎️ Need a human adviser? Call ${cfg.HUMAN_PHONE} (${cfg.HUMAN_HOURS_EN}). On WhatsApp I'm the one answering: text, voice note and photo.`
  }
  // web: the panel already shows the WhatsApp button, so no raw URL in the bubble
  return fr
    ? `📎 Pour envoyer une photo ou une note vocale, continuez avec moi sur *WhatsApp* (bouton ci-dessous) : votre demande y est déjà écrite, appuyez sur envoyer.\n☎️ Besoin d'un conseiller humain ? Appelez le ${cfg.HUMAN_PHONE} (${cfg.HUMAN_HOURS_FR}). Sur WhatsApp, c'est moi qui réponds : écrit, vocal et photo.`
    : `📎 To send a photo or a voice note, continue with me on *WhatsApp* (button below): your request is already written, just press send.\n☎️ Need a human adviser? Call ${cfg.HUMAN_PHONE} (${cfg.HUMAN_HOURS_EN}). On WhatsApp I'm the one answering: text, voice note and photo.`
}

/**
 * Advance the running flow with the user's message.
 * Returns { replies, done, saved? } — the caller persists state and records.
 */
function advance(flow, text, lang, chatId, phone) {
  const fr = lang !== 'en'
  const def = FLOW_DEFS[flow.type]
  const raw = String(text || '').trim()

  if (flow.step >= def.steps.length) {
    return { replies: [], done: true }
  }

  const step = def.steps[flow.step]
  const value = SKIP_WORDS.has(raw.toLowerCase().replace(/[.!?]/g, '')) ? null : raw

  if (value != null) flow.data[step] = value.slice(0, 300)
  flow.step++

  // next prompt?
  if (flow.step < def.steps.length) {
    const next = def.steps[flow.step]
    // notes/skip-friendly steps: still ask (with skip hint inside the prompt)
    const prompt = def.prompts[next][fr ? 'fr' : 'en']
    return { replies: [prompt], done: false }
  }

  // finished → record it
  if (flow.type === 'devis' || flow.type === 'sinistre') {
    const r = ref(def.doneRef)
    const record = {
      ref: r,
      chatId,
      phone: flow.data.phone || phone || null,
      lang,
      product: normalizeProduct(flow.data.product) || (flow.type === 'sinistre' ? '' : ''),
      name: flow.data.name || '',
      city: flow.data.city || '',
      notes: flow.data.notes || '',
      description: flow.data.description || '',
      policy: flow.data.policy || '',
      status: 'new',
      createdAt: new Date().toISOString(),
    }
    const done = def.done[fr ? 'fr' : 'en'](r)
    return { replies: [done], done: true, saved: { kind: flow.type, record } }
  }

  if (flow.type === 'espace') {
    const city = flow.data.city || ''
    const found = knowledge.branchesFor(city)
    let reply
    if (found.length) {
      const list = found.slice(0, 4).map((b) => `• ${b}`).join('\n')
      reply = fr
        ? `Voilà nos *Espace Clients* autour de *${city}* 📍\n\n${list}\n\nVos contrats et vos documents personnels y sont accessibles en toute sécurité 🙂 Besoin d’autre chose ?`
        : `Here are the *Espace Clients* around *${city}* 📍\n\n${list}\n\nYour policies and personal documents are safely accessible there 🙂 Anything else I can help with?`
    } else {
      reply = fr
        ? `Je n’ai pas encore d’Espace Clients listé pour *${city}* dans mes notes 🤔 — mais rassurez-vous, le réseau AGC couvre tout le Cameroun 🇨🇲. Le siège à Akwa (Immeuble le Cauris, Rue Alfred Saker, Douala) ou le +237 694 13 38 76 vous orienteront exactement 🙂 Dites-moi si je peux aider autrement !`
        : `I don’t have an Espace Clients listed for *${city}* in my notes yet 🤍 — but don’t worry, the AGC network covers all of Cameroon 🇨🇲. The head office in Akwa (Immeuble le Cauris, Rue Alfred Saker, Douala) or +237 694 13 38 76 will point you exactly 🙂 Anything else I can help with?`
    }
    return { replies: [reply], done: true }
  }

  return { replies: [], done: true }
}

/** First message that opens a given flow. */
function openingPrompt(type, lang) {
  const def = FLOW_DEFS[type]
  if (!def) return null
  const step = def.steps[0]
  return def.prompts[step][lang !== 'en' ? 'fr' : 'en']
}

module.exports = { FLOW_DEFS, startFlow, advance, openingPrompt }
