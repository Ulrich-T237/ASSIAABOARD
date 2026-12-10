'use strict'

// The web version of ASSIAA's decision tree — identical behaviour to the WhatsApp
// assistant: greeting script → running flows → menu choices → Espace Clients → brain.
// Only difference: replies can carry a "Continuer vers WhatsApp" hand-off link.

const cfg = require('./config')
const sessions = require('./session')
const { detectLang, isGreeting, isCancel } = require('./lang')
const greeting = require('./greeting')
const flows = require('./flows')
const outbox = require('./outbox')
const brain = require('./brain')

/** Build a wa.me link with a pre-filled message. */
function waLink(text) {
  const message = text || cfg.WHATSAPP_OPENER
  return `https://wa.me/${cfg.WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`
}

function waPayload(label, text) {
  return {
    url: waLink(text),
    label: label || 'Continuer sur WhatsApp',
    number: cfg.WHATSAPP_NUMBER,
  }
}

const ESACE_RE = [
  /espace\s+clients?/i,
  /(voir|consulter|acceder|recuperer|chercher|check|open|access)[^?.!]{0,25}mon\s+(numero\s+de\s+)?contrat/i,
  /mon\s+(numero\s+de\s+)?contrat/i,
  /\bmy\s+(policy|contract|policies)\b/i,
  /\b(contract|policy)\s+(number|details|status)\b/i,
]

function isEspaceIntent(text) {
  return ESACE_RE.some((re) => re.test(String(text || '')))
}

/** Opening state when the page/panel is opened: the greeting script, straight away. */
function start(sessionId, lang) {
  const session = sessions.getOrCreate(sessionId)
  const useLang = lang === 'en' ? 'en' : useLangOrDetected(session)
  session.lang = useLang          // sticky: a number or a one-word answer must not drop us back to French
  session.flow = null
  const replies = greeting.greetingBundle(useLang)
  sessions.push(session, 'assistant', replies.join('\n'))
  return { sessionId: session.id, replies, lang: useLang, wa: waPayload() }
}

function useLangOrDetected(session) {
  return session.lang === 'en' ? 'en' : 'fr'
}

/**
 * Handle one user message.
 * @returns {{ sessionId:string, replies:string[], lang:'fr'|'en', wa?:object, acted:string }}
 */
async function handle(sessionId, text, opts = {}) {
  const session = sessions.getOrCreate(sessionId)
  const raw = String(text || '').trim()
  if (!raw) return { sessionId: session.id, replies: [], lang: session.lang, acted: 'empty' }

  const detected = detectLang(raw, session.lang)
  // The visitor's explicit choice (FR/EN button) wins — unless the message itself
  // is clearly written in the other language.
  let lang = detected !== session.lang ? detected : (opts.lang === 'en' || opts.lang === 'fr' ? opts.lang : detected)


  /* 1) THE SCRIPT — any greeting → full intro + menu (fresh start) */
  const g = isGreeting(raw)
  if (g.yes) {
    lang = g.lang
    session.flow = null
    const replies = greeting.greetingBundle(lang)
    sessions.push(session, 'user', raw)
    sessions.push(session, 'assistant', replies.join('\n'))
    return { sessionId: session.id, replies, lang, acted: 'greeting', wa: waPayload() }
  }

  // A number ("4"), a city or a single word carries no language signal:
  // the conversation must keep the language it started in.
  session.lang = lang

  /* 2) Cancellation */
  if (isCancel(raw)) {
    const hadFlow = Boolean(session.flow)
    session.flow = null
    const replies = []
    if (hadFlow) {
      replies.push(
        lang === 'en'
          ? 'No problem, we stop right there 🙂 What would you like to do next?'
          : 'Pas de souci, on s’arrête là 🙂 Que souhaitez-vous faire maintenant ?'
      )
    }
    replies.push(greeting.menuText(lang))
    sessions.push(session, 'user', raw)
    sessions.push(session, 'assistant', replies.join('\n'))
    return { sessionId: session.id, replies, lang, acted: 'cancel' }
  }

  /* A bare menu number always means the menu — even in the middle of a flow.
     Without this, clicking a chip while a wizard is open feeds « 7 » into the
     « which product? » question and the visitor is stuck. */
  if (session.flow && /^\s*(?:10|[1-9])\s*$/.test(raw)) session.flow = null

  /* 3) A running flow collects its next answer */
  if (session.flow && flows.FLOW_DEFS[session.flow.type]) {
    const flow = session.flow
    const result = flows.advance(flow, raw, lang, session.id, null)
    session.flow = result.done ? null : flow
    let wa

    if (result.saved) {
      const rec = result.saved.record
      const fr = lang !== 'en'
      // hand the collected details to ASSIAA on WhatsApp, so the visitor continues with her
      const summary =
        result.saved.kind === 'devis'
          ? fr
            ? `Bonjour ASSIAA 👋 Je viens du site AGC.\nDemande de devis ${rec.ref}\n• Produit : ${rec.product || '—'}\n• Nom : ${rec.name || '—'}\n• Ville : ${rec.city || '—'}\n• Détail : ${rec.notes || '—'}`
            : `Hello ASSIAA 👋 I'm coming from the AGC website.\nQuote request ${rec.ref}\n• Product: ${rec.product || '—'}\n• Name: ${rec.name || '—'}\n• City: ${rec.city || '—'}\n• Details: ${rec.notes || '—'}`
          : fr
            ? `Bonjour ASSIAA 👋 Je viens du site AGC.\nDéclaration de sinistre ${rec.ref}\n• Description : ${rec.description || '—'}\n• Ville : ${rec.city || '—'}\n• Contrat : ${rec.policy || '—'}`
            : `Hello ASSIAA 👋 I'm coming from the AGC website.\nClaim ${rec.ref}\n• Description: ${rec.description || '—'}\n• City: ${rec.city || '—'}\n• Policy: ${rec.policy || '—'}`
      wa = waPayload('Continuer sur WhatsApp', summary)
      result.replies.push(
        fr
          ? 'Vous pouvez aussi continuer avec moi sur WhatsApp 🙂 Votre demande y est déjà résumée.'
          : 'You can also carry on with me on WhatsApp 🙂 Your request is already summarised there.'
      )
      // best-effort trace on the server (no database needed)
      console.log(`[web] ${result.saved.kind} ${rec.ref} — ${rec.name || rec.city || 'anon'} — ${rec.product || rec.description || ''}`)
      // the same outbox as the Facebook Worker: Sheet + email to the desk
      outbox.onSaved(result.saved.kind, rec, 'Site web').catch(() => {})
    }

    sessions.push(session, 'user', raw)
    if (result.replies.length) sessions.push(session, 'assistant', result.replies.join('\n'))
    return { sessionId: session.id, replies: result.replies, lang, acted: 'flow', wa: wa || waPayload() }
  }

  /* 4) Menu — number or keyword */
  const choice = greeting.detectChoice(raw)
  if (choice === 6 || choice === 7) {
    const type = choice === 6 ? 'devis' : 'sinistre'
    const opened = flows.startFlow(type, {})
    session.flow = opened.flow
    const replies = [flows.openingPrompt(type, lang)]
    sessions.push(session, 'user', raw)
    sessions.push(session, 'assistant', replies[0])
    return { sessionId: session.id, replies, lang, acted: 'menu', wa: waPayload() }
  }
  if (choice != null) {
    // Products are answered by the brain, not by raw excerpts of the French site:
    // it keeps the answer in the customer's language and reads like a person.
    const TOPIC_ASK = {
      1: { fr: 'Parle-moi de l’assurance automobile AGC.', en: 'Tell me about AGC motor insurance.' },
      2: { fr: 'Parle-moi de l’assurance santé AGC.', en: 'Tell me about AGC health insurance.' },
      3: { fr: 'Parle-moi de l’assurance voyage AGC.', en: 'Tell me about AGC travel insurance.' },
      4: { fr: 'Parle-moi de l’assurance MRH habitation AGC.', en: 'Tell me about AGC home (MRH) insurance.' },
      5: { fr: 'Quels autres produits AGC propose-t-elle ?', en: 'What other products does AGC offer?' },
      8: { fr: 'Parle-moi de la carte santé AGC.', en: 'Tell me about the AGC health card.' },
    }
    if (TOPIC_ASK[choice]) {
      // The synthetic question carries its own language instruction: the knowledge
      // base is in French, so without it the answer drifts back to French.
      const ask = (lang === 'en' ? 'Answer in English, one short WhatsApp-style message, and end with ONE simple next step (a quote, option 6). ' : 'Réponds en français, en un seul message court façon WhatsApp, et termine par UNE proposition simple (un devis, option 6). ')
        + TOPIC_ASK[choice][lang === 'en' ? 'en' : 'fr']
      const reply = await brain.chat({ history: sessions.recent(session, 24), userText: ask, lang })
      sessions.push(session, 'user', raw)
      sessions.push(session, 'assistant', reply)
      return { sessionId: session.id, replies: [reply], lang, acted: 'menu', wa: waPayload() }
    }
    const reply = greeting.answerTopic(choice, lang)
    sessions.push(session, 'user', raw)
    sessions.push(session, 'assistant', reply)
    return { sessionId: session.id, replies: [reply], lang, acted: 'menu', wa: waPayload() }
  }

  /* 5) Private contracts → Espace Clients (she asks the city) */
  if (isEspaceIntent(raw)) {
    const opened = flows.startFlow('espace', {})
    session.flow = opened.flow
    const replies = [flows.openingPrompt('espace', lang)]
    sessions.push(session, 'user', raw)
    sessions.push(session, 'assistant', replies[0])
    return { sessionId: session.id, replies, lang, acted: 'espace', wa: waPayload() }
  }

  /* 6) Everything else → the same Gemini brain, same knowledge, same tool */
  const history = sessions.recent(session, 24)
  const reply = await brain.chat({ history, userText: raw, lang })
  sessions.push(session, 'user', raw)
  sessions.push(session, 'assistant', reply)
  return { sessionId: session.id, replies: [reply], lang, acted: 'brain', wa: waPayload() }
}

module.exports = { start, handle, waLink, waPayload, isEspaceIntent }
