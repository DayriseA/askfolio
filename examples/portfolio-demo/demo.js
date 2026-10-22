// Host-page script of the demo (docs/08-widget.md §14, §15): scope and job-offer buttons that
// open the widget, hidden while the service is unavailable or out of budget, and a console log of
// every `askfolio:*` event. Events carry no message text (docs/08 §4), so nothing of a
// conversation or a job offer reaches the console.
const EVENTS = [
  "askfolio:open",
  "askfolio:close",
  "askfolio:message",
  "askfolio:error",
  "askfolio:statechange",
];

await customElements.whenDefined("askfolio-chat");
const chat = document.querySelector("askfolio-chat");
const buttons = document.querySelectorAll("button.ask[data-scope], button.ask[data-view]");

const sync = (state) => {
  for (const button of buttons) {
    button.hidden = state === "unavailable" || state === "budget-exhausted";
  }
};

for (const name of EVENTS) {
  chat.addEventListener(name, (event) => console.log(name, event.detail));
}
chat.addEventListener("askfolio:statechange", (event) => sync(event.detail.state));
sync(chat.state);

for (const button of buttons) {
  button.addEventListener("click", () =>
    chat.open({
      scope: button.dataset.scope,
      draft: button.dataset.draft,
      view: button.dataset.view,
    }),
  );
}

const toggle = document.getElementById("lang-toggle");
toggle.addEventListener("click", () => {
  const french = chat.getAttribute("lang") !== "fr";
  chat.setAttribute("lang", french ? "fr" : "en");
  toggle.textContent = french ? "Switch the widget to English" : "Switch the widget to French";
});
