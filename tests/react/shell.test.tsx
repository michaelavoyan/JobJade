import { test, expect } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import App from "../../src/ui/App.tsx";
import { renderWithClient } from "./helpers.tsx";
import { fakeServer } from "./server.ts";

test("the footer names the author and links out", async () => {
  fakeServer();
  renderWithClient(<App />);

  expect(
    await screen.findByText(`© ${new Date().getFullYear()} Michael Avoyan`),
  ).toBeTruthy();
  const github = screen.getByRole("link", { name: "GitHub" });
  expect(github.getAttribute("href")).toBe("https://github.com/michaelavoyan/JobJade");
  expect(github.querySelector("svg")).toBeTruthy();
  const linkedin = screen.getByRole("link", { name: "LinkedIn" });
  expect(linkedin.getAttribute("href")).toBe("https://www.linkedin.com/company/jobjade/");
  expect(linkedin.querySelector("svg")).toBeTruthy();
  const facebook = screen.getByRole("link", { name: "Facebook" });
  expect(facebook.getAttribute("href")).toBe("https://www.facebook.com/profile.php?id=61597444394294");
  expect(facebook.querySelector("svg")).toBeTruthy();
  const medium = screen.getByRole("link", { name: "Medium" });
  expect(medium.getAttribute("href")).toBe("https://medium.com/@michael.avoyan");
  expect(medium.querySelector("svg")).toBeTruthy();
});

const footerPrivacy = () =>
  within(screen.getByRole("contentinfo")).getByRole("button", { name: "Privacy" });

test("the footer opens the privacy notice", async () => {
  fakeServer();
  renderWithClient(<App />);

  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(footerPrivacy());
  expect(screen.getByRole("heading", { name: "Privacy notice" })).toBeTruthy();
  expect(screen.getByText(/Effective 16 December 2026/)).toBeTruthy();
  expect(screen.getByText(/What leaves the browser/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("heading", { name: "Privacy notice" })).toBeNull();
});

test("the footer opens the terms", async () => {
  fakeServer();
  renderWithClient(<App />);

  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "Terms" }));
  expect(screen.getByRole("heading", { name: "Terms of use" })).toBeTruthy();
  expect(screen.getByText(/Effective 16 December 2026/)).toBeTruthy();
  expect(screen.getByText(/No employment guarantee/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("heading", { name: "Terms of use" })).toBeNull();
});

test("a legal dialog opens at its top with focus on the panel", async () => {
  fakeServer();
  renderWithClient(<App />);

  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "Terms" }));

  const dialog = screen.getByRole("dialog");
  // Focus belongs to the dialog, not to the Close button at its end: focusing
  // the button scrolled the panel to the fine print.
  expect(document.activeElement).toBe(dialog);
  expect(dialog.getAttribute("tabindex")).toBe("-1");
  expect(dialog.querySelector("h2")?.textContent).toBe("Terms of use");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
});

test("only owner mode says the site pays for the keys", async () => {
  fakeServer();
  renderWithClient(<App settingsOn={false} />);

  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(footerPrivacy());
  expect(screen.getByText(/billed to its owner/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
});

test("per-user mode leaves the owner sentence out", async () => {
  fakeServer();
  renderWithClient(<App />);

  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(footerPrivacy());
  expect(screen.queryByText(/billed to its owner/)).toBeNull();
  expect(screen.getByText(/any key you enter stay in this browser/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
});

const support = "https://github.com/sponsors/example";

test("support stays hidden when the build has no support page", async () => {
  fakeServer();
  renderWithClient(<App />);
  await screen.findByText(/Michael Avoyan/);
  expect(within(screen.getByRole("contentinfo")).queryByRole("button", { name: "Support" })).toBeNull();
  expect(within(screen.getByRole("banner")).queryByRole("button", { name: "Support" })).toBeNull();
});

test("the header shows a labeled Support button beside Settings when configured", async () => {
  fakeServer();
  renderWithClient(<App supportUrl={support} />);
  await screen.findByText(/Michael Avoyan/);

  const header = within(screen.getByRole("banner"));
  const supportButton = header.getByRole("button", { name: "Support" });
  expect(header.getByRole("button", { name: "Settings" })).toBeTruthy();
  expect(supportButton.querySelector("svg")).toBeTruthy();
  expect(supportButton.textContent).toContain("Support");
  fireEvent.click(supportButton);
  expect(screen.getByRole("heading", { name: "Support JobJade" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Sponsor on GitHub Sponsors/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("heading", { name: "Support JobJade" })).toBeNull();
});

test("the footer support link opens the dialog", async () => {
  fakeServer();
  renderWithClient(<App supportUrl={support} />);
  await screen.findByText(/Michael Avoyan/);

  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "Support" }));
  expect(screen.getByRole("heading", { name: "Support JobJade" })).toBeTruthy();
  expect(screen.getByText("Model tokens")).toBeTruthy();
  expect(screen.getByText(/GitHub Sponsors opens in a new tab/)).toBeTruthy();
  const link = screen.getByRole("link", { name: /Sponsor on GitHub Sponsors/ });
  expect(link.getAttribute("href")).toBe(support);
  expect(link.getAttribute("target")).toBe("_blank");
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("heading", { name: "Support JobJade" })).toBeNull();
});

test("the support prompt appears after Applied, not after Skip", async () => {
  fakeServer();
  const { unmount } = renderWithClient(<App supportUrl={support} />);
  await screen.findByText("Mobile Team Lead");

  fireEvent.click(screen.getByRole("button", { name: /Skip/ }));
  expect(screen.queryByText(/Glad it helped/)).toBeNull();
  expect(await screen.findByText("1 hidden")).toBeTruthy();
  unmount();

  fakeServer();
  renderWithClient(<App supportUrl={support} />);
  await screen.findByText("Mobile Team Lead");
  fireEvent.click(screen.getByRole("button", { name: /Applied/ }));
  expect(await screen.findByText(/Glad it helped/)).toBeTruthy();
  expect(screen.getByText(/model tokens/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Sponsor" }));
  expect(screen.getByRole("heading", { name: "Support JobJade" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByText(/Glad it helped/)).toBeNull();
});

test("a Ko-fi tip is the easy option beside GitHub Sponsors", async () => {
  fakeServer();
  const tip = "https://ko-fi.com/michaelavoyan";
  renderWithClient(<App supportUrl={support} tipUrl={tip} />);
  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Support" }));

  const tipLink = screen.getByRole("link", { name: /Send a one-time tip via Ko-fi/ });
  expect(tipLink.getAttribute("href")).toBe(tip);
  expect(tipLink.getAttribute("target")).toBe("_blank");
  const githubLink = screen.getByRole("link", { name: /Sponsor on GitHub Sponsors/ });
  expect(githubLink.getAttribute("href")).toBe(support);
  expect(screen.getByText(/No GitHub account is needed for the one-time tip/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
});

test("a tip-only deployment shows the option with no GitHub link", async () => {
  fakeServer();
  const tip = "https://ko-fi.com/michaelavoyan";
  renderWithClient(<App tipUrl={tip} />);
  await screen.findByText(/Michael Avoyan/);
  expect(within(screen.getByRole("banner")).getByRole("button", { name: "Support" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "Support" }));
  expect(screen.getByRole("link", { name: /Send a one-time tip via Ko-fi/ }).getAttribute("href")).toBe(tip);
  expect(screen.queryByRole("link", { name: /GitHub Sponsors/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
});

test("the footer shows the version when the build provides one", async () => {
  fakeServer();
  renderWithClient(<App version="9.9.9" />);
  const line = await screen.findByText(/v9\.9\.9/);
  expect(line.getAttribute("dir")).toBe("ltr");
});

test("the React shell renders", async () => {
  fakeServer();
  renderWithClient(<App />);
  expect(screen.getByRole("heading", { name: "JobJade" })).toBeTruthy();
  const mark = document.querySelector(".mark svg");
  expect(mark).toBeTruthy();
  expect(mark?.querySelectorAll("rect").length).toBe(1);
  expect(mark?.querySelector("rect[stroke]")).toBeNull();
  expect(await screen.findByText("CV: jane-doe.pdf")).toBeTruthy();
  expect(await screen.findByText("Mobile Team Lead")).toBeTruthy();
});

test("the Settings support button uses the same jade heart as the header", async () => {
  fakeServer();
  renderWithClient(<App supportUrl={support} />);
  await screen.findByText(/Michael Avoyan/);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const settings = within(screen.getByRole("dialog"));
  const button = settings.getByRole("button", { name: "Support JobJade" });
  expect(button.className).toContain("support-button");
  expect(button.querySelector("svg")).toBeTruthy();
  expect(button.querySelector("svg path")?.getAttribute("fill")).toContain("url(#");
  fireEvent.click(button);
  expect(screen.getByRole("heading", { name: "Support JobJade" })).toBeTruthy();
});
