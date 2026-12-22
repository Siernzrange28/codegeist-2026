'use strict';

// Turns the state of one request into one sentence a customer can act on.
// Order matters: the first true thing is what's really holding the request up.
const WAIT_VERB =
  /(?:waiting|pending|awaiting|need\w*|espera\w*|pendiente|aguardando|pendente|attente|besoin|wart\w*|ausstehend|r[uü]ckmeldung)/i;
const WAIT_WHO =
  /\b(?:customer|reporter|requester|requestor|user|cliente|solicitante|usuario|usu[aá]rio|informador|relator|client|demandeur|utilisateur|rapporteur|kunde\w*|anfrager|benutzer|melder)\b/i;
const NOT_FINISHED =
  /cancel|declin|reject|withdraw|duplicate|won'?t|rechaz|deneg|retir|duplicad|descart|recus|rejeit|annul|refus|rejet|doublon|dupliqu|abgebrochen|stornier|abgelehnt|zur[uü]ckgezogen|duplikat|doppelt|no se har[aá]|nicht erledigt/i;

const waitsForCustomer = (name) => WAIT_VERB.test(name) && WAIT_WHO.test(name);

const CALLED = {
  full: (person) => person?.name,
  first: (person) => person?.name?.trim().split(/\s+/)[0],
  team: () => null,
};

const called = (person, show) => (CALLED[show] ?? CALLED.first)(person) || null;

const isQuestion = (text) =>
  /[?¿]/.test(String(text ?? '').slice(-600).replace(/https?:\/\/\S+/gi, ''));

function openApproval(approvals) {
  return (approvals ?? []).find((a) => a.finalDecision === 'pending') ?? null;
}

function tell(facts, { viewer = null, show = 'first' } = {}) {
  const { status, created, resolved, statusSince, assignee, reporter, approvals, lastComment } = facts;

  if (status.category === 'done') {
    const resolution = facts.resolution ?? '';
    if (NOT_FINISHED.test(`${status.name} ${resolution}`)) {
      const label = NOT_FINISHED.test(status.name) ? status.name : resolution || status.name;
      return {
        kind: 'closed',
        headline: `Closed as "${label}".`,
        since: resolved ?? statusSince,
        ask: null,
      };
    }
    return { kind: 'done', headline: "It's done.", since: resolved ?? statusSince, ask: null };
  }

  const approval = openApproval(approvals);
  if (approval) {
    const left = approval.approvers.filter((a) => a.decision === 'pending');
    const since = approval.created ?? statusSince ?? created;
    if (viewer && left.some((a) => a.id === viewer)) {
      return { kind: 'you', headline: "It's waiting for your yes or no.", since, ask: null };
    }
    const only = left.length === 1 ? called(left[0], show) : null;
    return {
      kind: 'approval',
      who: only ? left[0] : null,
      headline: only
        ? `It's waiting for ${only} to say yes.`
        : left.length > 1
          ? `It's waiting for one of ${left.length} people to say yes.`
          : "It's waiting for someone to say yes.",
      since,
      ask: 'approver',
      askWho: left.length === 1 ? left[0] : null,
    };
  }

  const theyAsked =
    lastComment && lastComment.author?.id !== reporter?.id && isQuestion(lastComment.text);
  if (waitsForCustomer(status.name) || (theyAsked && !lastComment.robot)) {
    const mine = viewer && viewer === reporter?.id;
    const from = lastComment && lastComment.author?.id !== reporter?.id ? lastComment : null;
    const name = from ? called(from.author, show) : null;
    const asker = name ?? 'The team';
    const them = called(reporter, show) ?? 'the person who asked';
    return {
      kind: mine ? 'you' : 'customer',
      who: from?.author ?? null,
      headline: mine
        ? `Your turn. ${asker} ${from ? 'asked you something' : 'needs an answer from you'}.`
        : `It's waiting for ${them} to answer.`,
      quote: from ? from.text.trim().slice(0, 280) : null,
      since: from?.created ?? statusSince,
      ask: null,
    };
  }

  const name = called(assignee, show);
  if (!assignee) {
    return {
      kind: 'nobody',
      headline: 'Nobody has picked it up yet.',
      since: created,
      ask: 'desk',
    };
  }
  const started = status.category === 'indeterminate';
  return {
    kind: started ? 'working' : 'queued',
    who: assignee,
    headline: started
      ? `${name ?? 'Someone'} is working on it.`
      : `${name ?? 'Someone'} has it but hasn't started.`,
    since: statusSince ?? created,
    ask: 'assignee',
    askWho: assignee,
  };
}

module.exports = { NOT_FINISHED, called, isQuestion, tell };
