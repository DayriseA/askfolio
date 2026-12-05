// UI copy (docs/08-widget.md §8): every visible string, in English and French. `{x}` are
// placeholders. The test suite checks this table against the document, key by key.
// `jobOffer.notice` is the notice shown above the job-offer form before any analysis, the
// future-tense text of docs/09 §6, from @askfolio/shared (a report shows its own disclaimer);
// `panel.disclosure` is the official AI disclosure, shared with the headless client.
import { JOB_OFFER_NOTICES } from "@askfolio/shared";
import { AI_DISCLOSURE } from "./disclosure.js";

export type Lang = "en" | "fr";

const EN = {
  "launcher.label": "Ask the AI assistant",
  "panel.title": "Portfolio assistant",
  "panel.disclosure": AI_DISCLOSURE.en,
  "panel.close": "Close",
  "panel.newConversation": "New conversation",
  "panel.jobOffer": "Analyse a job offer",
  "scope.label": "Topic: {scope}",
  "scope.profile": "profile",
  "scope.all": "all projects",
  "scope.project": "project {id}",
  "welcome.profile":
    "Hi! Ask me about the background, skills and experience of the author of this portfolio.",
  "welcome.project": "Hi! Ask me anything about the project {id}: goals, architecture, choices.",
  "welcome.all": "Hi! Ask me about the author of this portfolio and any of their projects.",
  "privacy.notice":
    "Questions are logged anonymously to improve this assistant. Do not share sensitive information.",
  "privacy.link": "Privacy",
  "input.label": "Your question",
  "input.placeholder": "Ask a question…",
  "input.send": "Send",
  "input.counter": "{n}/{max}",
  "input.tooLong": "Your message is too long ({max} characters max).",
  "session.pending": "Checking that you are human…",
  "session.failed": "The human check failed. Please try again.",
  "status.waking": "Waking up the assistant…",
  "status.searching": "Looking through the files…",
  "status.reading": "Reading {path}",
  "status.writing": "Writing the answer…",
  "status.checking": "Checking the answer before showing it…",
  "status.readingOffer": "Reading the job offer…",
  "status.uploading": "Sending the document…",
  "sources.title": "Sources",
  "sources.more": "+{n} more",
  "message.interrupted": "The answer was interrupted.",
  "conversation.expired": "Your previous conversation expired. A new one has started.",
  "conversation.scopeChanged": "New conversation. Topic: {scope}",
  "error.generic": "Something went wrong. Please try again.",
  "error.network": "The assistant cannot be reached. Check your connection and try again.",
  "error.retry": "Try again",
  "limited.text":
    "You have reached the message limit for now. Please come back later or get in touch directly.",
  "limited.conversation":
    "This conversation has reached its maximum length. Start a new one to continue.",
  "budget.text": "The assistant has reached its daily limit and will be back at {time}.",
  "budget.near": "The assistant is close to its daily limit and may pause until {time}.",
  "usage.share": "You have used {n}% of your daily limit.",
  "usage.reached": "You have reached your limit for today. You can ask again from {time}.",
  "unavailable.text": "The assistant is currently unavailable.",
  "contact.link": "Get in touch",
  "jobOffer.title": "Job offer analysis",
  "jobOffer.intro":
    "Paste the job offer or upload it as a PDF. The file and the text are not stored and not logged.",
  "jobOffer.textLabel": "Job offer text",
  "jobOffer.textPlaceholder": "Paste the full text of the offer here…",
  "jobOffer.fileLabel": "Or upload a PDF ({size} MB and {pages} pages max)",
  "jobOffer.fileRemove": "Remove the file",
  "jobOffer.submit": "Analyse",
  "jobOffer.back": "Back to the chat",
  "jobOffer.errorType": "Only PDF files are accepted.",
  "jobOffer.errorSize": "The file is too large ({size} MB max).",
  "jobOffer.errorUnreadable":
    "The text of this PDF could not be read. Please paste the offer instead.",
  "jobOffer.errorTooShort": "This text is too short to be a job offer.",
  "jobOffer.errorTooLong": "This text is too long ({max} characters max).",
  "jobOffer.notice": JOB_OFFER_NOTICES.en,
  "report.summary": "Summary",
  "report.requirements": "Requirements",
  "report.importance.must": "Required",
  "report.importance.nice": "Nice to have",
  "report.match.strong": "Strong match",
  "report.match.partial": "Partial match",
  "report.match.none": "No evidence found",
  "report.match.unknown": "Cannot be assessed",
  "report.evidence": "Evidence",
  "report.evidence.profile": "Profile",
  "report.gaps": "Gaps",
  "report.questions": "Questions to ask the candidate",
  "report.truncated": "The offer was long; only its first part was analysed.",
  "code.copy": "Copy",
} as const;

export type CopyKey = keyof typeof EN;

const FR: { readonly [K in CopyKey]: string } = {
  "launcher.label": "Demander à l'assistant IA",
  "panel.title": "Assistant du portfolio",
  "panel.disclosure": AI_DISCLOSURE.fr,
  "panel.close": "Fermer",
  "panel.newConversation": "Nouvelle conversation",
  "panel.jobOffer": "Analyser une offre d'emploi",
  "scope.label": "Sujet : {scope}",
  "scope.profile": "profil",
  "scope.all": "tous les projets",
  "scope.project": "projet {id}",
  "welcome.profile":
    "Bonjour ! Posez-moi vos questions sur le parcours, les compétences et l'expérience de l'auteur de ce portfolio.",
  "welcome.project":
    "Bonjour ! Posez-moi vos questions sur le projet {id} : objectifs, architecture, choix techniques.",
  "welcome.all": "Bonjour ! Posez-moi vos questions sur l'auteur de ce portfolio et ses projets.",
  "privacy.notice":
    "Les questions sont journalisées anonymement pour améliorer l'assistant. Ne partagez pas d'informations sensibles.",
  "privacy.link": "Confidentialité",
  "input.label": "Votre question",
  "input.placeholder": "Posez votre question…",
  "input.send": "Envoyer",
  "input.counter": "{n}/{max}",
  "input.tooLong": "Votre message est trop long ({max} caractères maximum).",
  "session.pending": "Vérification anti-robot…",
  "session.failed": "La vérification anti-robot a échoué. Veuillez réessayer.",
  "status.waking": "Réveil de l'assistant…",
  "status.searching": "Recherche dans les fichiers…",
  "status.reading": "Lecture de {path}",
  "status.writing": "Rédaction de la réponse…",
  "status.checking": "Vérification de la réponse avant affichage…",
  "status.readingOffer": "Lecture de l'offre…",
  "status.uploading": "Envoi du document…",
  "sources.title": "Sources",
  "sources.more": "+{n} autres",
  "message.interrupted": "La réponse a été interrompue.",
  "conversation.expired": "Votre conversation précédente a expiré. Une nouvelle a commencé.",
  "conversation.scopeChanged": "Nouvelle conversation. Sujet : {scope}",
  "error.generic": "Une erreur est survenue. Veuillez réessayer.",
  "error.network": "L'assistant est injoignable. Vérifiez votre connexion et réessayez.",
  "error.retry": "Réessayer",
  "limited.text":
    "Vous avez atteint la limite de messages pour le moment. Revenez plus tard ou prenez contact directement.",
  "limited.conversation":
    "Cette conversation a atteint sa longueur maximale. Démarrez-en une nouvelle pour continuer.",
  "budget.text": "L'assistant a atteint sa limite quotidienne et sera de retour à {time}.",
  "budget.near":
    "L'assistant approche de sa limite quotidienne et pourrait s'interrompre jusqu'à {time}.",
  "usage.share": "Vous avez utilisé {n} % de votre limite quotidienne.",
  "usage.reached":
    "Vous avez atteint votre limite pour aujourd'hui. Vous pourrez à nouveau poser des questions à partir de {time}.",
  "unavailable.text": "L'assistant est actuellement indisponible.",
  "contact.link": "Prendre contact",
  "jobOffer.title": "Analyse d'offre d'emploi",
  "jobOffer.intro":
    "Collez l'offre ou déposez-la en PDF. Le fichier et le texte ne sont ni conservés ni journalisés.",
  "jobOffer.textLabel": "Texte de l'offre",
  "jobOffer.textPlaceholder": "Collez ici le texte complet de l'offre…",
  "jobOffer.fileLabel": "Ou déposez un PDF ({size} Mo et {pages} pages maximum)",
  "jobOffer.fileRemove": "Retirer le fichier",
  "jobOffer.submit": "Analyser",
  "jobOffer.back": "Retour au chat",
  "jobOffer.errorType": "Seuls les fichiers PDF sont acceptés.",
  "jobOffer.errorSize": "Le fichier est trop volumineux ({size} Mo maximum).",
  "jobOffer.errorUnreadable":
    "Le texte de ce PDF n'a pas pu être lu. Veuillez coller l'offre à la place.",
  "jobOffer.errorTooShort": "Ce texte est trop court pour être une offre d'emploi.",
  "jobOffer.errorTooLong": "Ce texte est trop long ({max} caractères maximum).",
  "jobOffer.notice": JOB_OFFER_NOTICES.fr,
  "report.summary": "Synthèse",
  "report.requirements": "Exigences",
  "report.importance.must": "Requis",
  "report.importance.nice": "Souhaité",
  "report.match.strong": "Correspondance forte",
  "report.match.partial": "Correspondance partielle",
  "report.match.none": "Aucun élément trouvé",
  "report.match.unknown": "Non évaluable",
  "report.evidence": "Éléments",
  "report.evidence.profile": "Profil",
  "report.gaps": "Écarts",
  "report.questions": "Questions à poser au candidat",
  "report.truncated": "L'offre était longue ; seule sa première partie a été analysée.",
  "code.copy": "Copier",
};

export const COPY: { readonly [L in Lang]: { readonly [K in CopyKey]: string } } = {
  en: EN,
  fr: FR,
};

/** The string of `key` in `lang`, with each `{name}` replaced by `params[name]`. */
export function t(
  lang: Lang,
  key: CopyKey,
  params?: Readonly<Record<string, string | number>>,
): string {
  const text = COPY[lang][key];
  if (params === undefined) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] === undefined ? match : String(params[name]),
  );
}
