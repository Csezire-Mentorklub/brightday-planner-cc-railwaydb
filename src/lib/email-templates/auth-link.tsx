// The sign-in emails: confirm a new account's address, or set a new password.
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components";

import { translate, type Lang } from "@/i18n";

import type { TemplateEntry } from "./registry";

export type AuthLinkKind = "verify" | "reset";

export interface AuthLinkProps {
  lang?: Lang;
  kind?: AuthLinkKind;
  /** The one-time link Better Auth made for this email. */
  url?: string;
}

const KEYS = {
  verify: {
    subject: "authEmail.verifySubject",
    heading: "authEmail.verifyHeading",
    lead: "authEmail.verifyLead",
    button: "authEmail.verifyButton",
  },
  reset: {
    subject: "authEmail.resetSubject",
    heading: "authEmail.resetHeading",
    lead: "authEmail.resetLead",
    button: "authEmail.resetButton",
  },
} as const;

const AuthLink = ({ lang = "hu", kind = "verify", url = "" }: AuthLinkProps) => {
  const keys = KEYS[kind];
  return (
    <Html lang={lang} dir="ltr">
      <Head />
      <Preview>{translate(lang, keys.lead)}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={brand}>{translate(lang, "app.name")}</Text>
          <Heading style={heading}>{translate(lang, keys.heading)}</Heading>
          <Text style={lead}>{translate(lang, keys.lead)}</Text>
          <Section style={{ textAlign: "center", margin: "28px 0 8px" }}>
            <Button href={url} style={button}>
              {translate(lang, keys.button)}
            </Button>
          </Section>
          <Text style={footer}>{translate(lang, "authEmail.expires")}</Text>
          <Text style={footer}>{translate(lang, "authEmail.notYou")}</Text>
        </Container>
      </Body>
    </Html>
  );
};

export const template = {
  component: AuthLink,
  subject: (data: Record<string, any>) => {
    const props = data as AuthLinkProps;
    return translate(props.lang ?? "hu", KEYS[props.kind ?? "verify"].subject);
  },
  displayName: "Sign-in link",
  previewData: {
    lang: "en",
    kind: "verify",
    url: "https://example.com/api/auth/verify-email?token=preview",
  } satisfies AuthLinkProps,
} satisfies TemplateEntry;

const font = "Nunito, 'Segoe UI', Arial, sans-serif";
const main = { backgroundColor: "#ffffff", fontFamily: font, color: "#1f1b2e" };
const container = { padding: "24px 20px", maxWidth: "560px" };
const brand = { fontSize: "14px", fontWeight: 800, color: "#6d3fd4", margin: "0 0 4px" };
const heading = { fontSize: "24px", fontWeight: 800, lineHeight: "1.25", margin: "0 0 8px" };
const lead = { fontSize: "16px", color: "#5b5670", margin: "0 0 20px" };
const button = {
  backgroundColor: "#6d3fd4",
  color: "#ffffff",
  fontSize: "16px",
  fontWeight: 700,
  borderRadius: "999px",
  padding: "14px 28px",
  textDecoration: "none",
};
const footer = { fontSize: "13px", color: "#7a7590", margin: "20px 0 0" };
