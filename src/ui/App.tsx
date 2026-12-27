import { useEffect, useRef } from "react";
import { Footer } from "./components/Footer.tsx";
import { RunPanel } from "./components/RunPanel.tsx";
import { SearchDiagnostics } from "./components/SearchDiagnostics.tsx";
import { Header } from "./components/Header.tsx";
import { Matches } from "./components/matches/Matches.tsx";
import { HiddenPanel } from "./components/hidden/HiddenPanel.tsx";
import { LearningPanel } from "./components/learning/LearningPanel.tsx";
import { PrivacyGate } from "./components/Privacy.tsx";
import { TermsGate } from "./components/Terms.tsx";
import { SupportGate, SupportPrompt } from "./components/Support.tsx";
import { GuideGate } from "./components/Guide.tsx";
import { useSupportStore } from "./state/support.ts";
import { Toast } from "./components/Toast.tsx";
import { Wizard } from "./components/wizard/Wizard.tsx";
import { useMasonry } from "./hooks/useMasonry.ts";
import { useScrollRestoration } from "./hooks/useScrollRestoration.ts";

export default function App({
  settingsOn = true,
  version,
  supportUrl,
  tipUrl,
}: {
  settingsOn?: boolean;
  version?: string;
  supportUrl?: string;
  tipUrl?: string;
}) {
  const setSupport = useSupportStore((store) => store.setEnabled);
  const supportEnabled = Boolean(supportUrl || tipUrl);
  useEffect(() => setSupport(supportEnabled), [setSupport, supportEnabled]);
  const board = useRef<HTMLElement | null>(null);
  useMasonry(board);
  useScrollRestoration();

  return (
    <>
      <Header
        settingsOn={settingsOn}
        supportUrl={supportEnabled ? (supportUrl || tipUrl) : undefined}
      />
      <main ref={board}>
        <Wizard ownerMode={!settingsOn} />
        <Matches>
          <HiddenPanel />
          <LearningPanel />
        </Matches>
      </main>
      <Footer version={version} supportUrl={supportEnabled ? (supportUrl || tipUrl) : undefined} />
      <SearchDiagnostics />
      <RunPanel />
      <GuideGate />
      <PrivacyGate ownerMode={!settingsOn} />
      <TermsGate />
      <SupportGate supportUrl={supportUrl} tipUrl={tipUrl} />
      <SupportPrompt supportUrl={supportUrl} tipUrl={tipUrl} />
      <Toast />
    </>
  );
}
