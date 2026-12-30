import { PageHeader } from "../../components/bento/SectionHeader.js";
import { EMAIL } from "../../content/links.js";
import { COOKIES, PRIVACY_SECTIONS, PRIVACY_UPDATED } from "../../content/privacy.js";
import { openConsentBanner } from "../../utils/consent/consent.js";

const HEADING = "text-2xl font-medium tracking-tight";
const CELL = "border-b border-black/10 py-2 pr-4 text-left align-top dark:border-white/10";

export default function Page() {
  return (
    <>
      <PageHeader title="Privacy and cookies" intro="What this site records about a visit, and how to change it. Statistics and recordings run only if you say yes." />
      <div className="mt-8 flex max-w-2xl flex-col gap-10 px-1 leading-relaxed">
        {PRIVACY_SECTIONS.map((section) => (
          <section key={section.title}>
            <h2 className={HEADING}>{section.title}</h2>
            {section.items.map((item) => (
              <p key={item.text} className="mt-3">
                {item.lead ? <strong className="font-medium">{item.lead} </strong> : null}
                {item.text}
              </p>
            ))}
          </section>
        ))}
        <section id="cookies" className="scroll-mt-28">
          <h2 className={HEADING}>Cookies</h2>
          <p className="mt-3">All of them are our own. There are no advertising cookies and no tracking cookies from other companies.</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className={`${CELL} font-medium`}>Name</th>
                  <th className={`${CELL} font-medium`}>What it does</th>
                  <th className={`${CELL} font-medium`}>Kept</th>
                </tr>
              </thead>
              <tbody>
                {COOKIES.map((cookie) => (
                  <tr key={cookie.name}>
                    <td className={CELL}><code>{cookie.name}</code></td>
                    <td className={CELL}>{cookie.purpose}</td>
                    <td className={CELL}>{cookie.kept}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={openConsentBanner} className="mt-5 h-11 cursor-pointer rounded-full bg-ink px-5 text-sm font-medium text-paper dark:bg-paper dark:text-ink">
            Change cookie settings
          </button>
        </section>
        <section>
          <h2 className={HEADING}>Contact</h2>
          <p className="mt-3">
            Questions about privacy? Email <a href={`mailto:${EMAIL}`} className="underline underline-offset-4">{EMAIL}</a>. Last updated {PRIVACY_UPDATED}.
          </p>
        </section>
      </div>
    </>
  );
}
