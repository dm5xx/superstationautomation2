'use strict';
// Settings > AI assistant (user decision 2026-12-30: copy and paste, no service, no key): makes a text for any AI chat, reads
// the answer and opens the normal import dialog with it. SSA² itself sends nothing to the internet.

class AssistantCard {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.rulesOf = null; // the stored rules this field shows; typed text is not overwritten by other changes
    live.on('config', () => this.render());
    $('aiMake').addEventListener('click', () => this.#make());
    $('aiCopy').addEventListener('click', () => copyText($('aiText').value, $('aiCopy'), $('aiText')));
    $('aiCheck').addEventListener('click', () => this.#check());
    $('aiCopyIssues').addEventListener('click', () => copyText(this.issueText, $('aiCopyIssues'), $('aiIssues')));
  }

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    const old = $('aiWhat').value;
    $('aiWhat').replaceChildren(opt('new', 'Make a new dashboard'),
      ...cfg.dashboards.map((d) => opt(`new:${d.id}`, `Make a new dashboard, with "${d.name}" as an example`)),
      ...cfg.dashboards.map((d) => opt(`change:${d.id}`, `Change the dashboard "${d.name}"`)));
    if ([...$('aiWhat').options].some((o) => o.value === old)) $('aiWhat').value = old;
    const stored = cfg.settings.stationRules;
    if (this.rulesOf === null || $('aiRules').value === this.rulesOf) $('aiRules').value = stored;
    this.rulesOf = stored;
  }

  async #make() {
    $('aiMsg').textContent = '';
    const [mode, id] = $('aiWhat').value.split(':');
    const rules = $('aiRules').value;
    try {
      if (rules !== this.live.config.settings.stationRules) await mutateConfig(this.live, (c) => { c.settings.stationRules = rules; });
      const { text } = await Api.post('/api/assistant/brief', { mode, dashboardId: id || null, wish: $('aiWish').value });
      $('aiText').value = text;
      $('aiSize').textContent = `${text.length.toLocaleString('en')} characters. Read it before you paste it: it holds the names of your devices, buttons and relays, but no addresses.`;
      $('aiOut').hidden = false;
    } catch (e) {
      $('aiMsg').textContent = e.issues && e.issues.length ? e.issues.map((i) => i.message).join('; ') : e.message;
    }
  }

  async #check() {
    $('aiIssueBox').hidden = true;
    try {
      const { file } = await Api.post('/api/assistant/answer', { text: $('aiAnswer').value });
      await this.shell.transferCard.open(file, 'answer of the AI', 'merge');
    } catch (e) {
      const issues = e.issues && e.issues.length ? e.issues : [{ path: '', message: e.message }];
      const lines = issues.map((i) => (i.path && i.path !== 'answer' ? `${i.path}: ${i.message}` : i.message));
      this.issueText = `SSA2 refused your answer. Correct these errors and answer with the complete JSON again:\n${lines.map((l) => `- ${l}`).join('\n')}`;
      $('aiIssues').replaceChildren(...lines.map((l) => el('li', { textContent: l })));
      $('aiIssueBox').hidden = false;
    }
  }
}
