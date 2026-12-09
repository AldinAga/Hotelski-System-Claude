import type { Localized, SiteBlock } from '@hotel/hub-protocol';
import type { ReactNode } from 'react';
import type { Ctx } from '../context';
import { tr } from '../i18n';
import { Figure, Picture } from './picture';

type Of<K extends SiteBlock['kind']> = Extract<SiteBlock, { kind: K }>;

/** Paragraphs from a text with blank lines between them. */
function Prose({ text, lang }: { text: Localized | undefined; lang: string }) {
  const parts = tr(text, lang)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <div className="hs-prose">
      {parts.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

function Section({ block, children, className }: { block: SiteBlock; children: ReactNode; className?: string }) {
  return (
    <section id={`b-${block.id}`} data-block={block.kind} className={`hs-block hs-${block.kind}${className ? ` ${className}` : ''}`}>
      <div className="hs-inner">{children}</div>
    </section>
  );
}

function Title({ text, ctx }: { text: Localized | undefined; ctx: Ctx }) {
  const s = tr(text, ctx.lang);
  return s ? <h2 className="hs-title">{s}</h2> : null;
}

function Hero({ b, ctx, h1 }: { b: Of<'hero'>; ctx: Ctx; h1: boolean }) {
  const Heading = h1 ? 'h1' : 'h2';
  return (
    <section id={`b-${b.id}`} data-block="hero" className={`hs-block hs-hero hs-hero-${ctx.hero}${b.photo ? '' : ' hs-hero-plain'}`}>
      <Picture ctx={ctx} id={b.photo} sizes={ctx.hero === 'split' ? '(min-width: 900px) 55vw, 100vw' : '100vw'} eager className="hs-hero-media" />
      <div className="hs-hero-text">
        <Heading className="hs-hero-title">{tr(b.title, ctx.lang)}</Heading>
        {b.subtitle && <p className="hs-hero-sub">{tr(b.subtitle, ctx.lang)}</p>}
        <a className="hs-button hs-button-accent" href={ctx.bookingUrl}>
          {ctx.t.book}
        </a>
      </div>
    </section>
  );
}

function Feature({ b, ctx }: { b: Of<'story'> | Of<'restaurant'>; ctx: Ctx }) {
  return (
    <Section block={b} className={b.photo ? 'hs-feature' : undefined}>
      <div className="hs-feature-text">
        <Title text={b.title} ctx={ctx} />
        <Prose text={b.text} lang={ctx.lang} />
      </div>
      <Figure ctx={ctx} id={b.photo} sizes="(min-width: 900px) 45vw, 100vw" />
    </Section>
  );
}

function Rooms({ b, ctx }: { b: Of<'rooms'>; ctx: Ctx }) {
  return (
    <Section block={b}>
      <Title text={b.title} ctx={ctx} />
      {b.intro && <Prose text={b.intro} lang={ctx.lang} />}
      <ul className="hs-cards">
        {ctx.pkg.rooms.map((room) => (
          <li key={room.unitTypeId} className="hs-card">
            <Picture ctx={ctx} id={room.photos[0]} sizes="(min-width: 900px) 33vw, 100vw" />
            <div className="hs-card-body">
              <h3>{tr(room.name, ctx.lang)}</h3>
              <p className="hs-meta">{ctx.t.guests(room.capacity)}</p>
              <Prose text={room.description} lang={ctx.lang} />
              <a className="hs-link" href={ctx.bookingUrl}>
                {ctx.t.book}
              </a>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Gallery({ b, ctx }: { b: Of<'gallery'>; ctx: Ctx }) {
  return (
    <Section block={b}>
      <Title text={b.title} ctx={ctx} />
      <ul className="hs-gallery-grid">
        {b.photos.map((id) => (
          <li key={id}>
            <Figure ctx={ctx} id={id} sizes="(min-width: 900px) 33vw, (min-width: 600px) 50vw, 100vw" />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Offers({ b, ctx }: { b: Of<'offers'>; ctx: Ctx }) {
  return (
    <Section block={b}>
      <Title text={b.title} ctx={ctx} />
      <ul className="hs-cards">
        {b.items.map((item, i) => (
          <li key={i} className="hs-card">
            <Picture ctx={ctx} id={item.photo} sizes="(min-width: 900px) 33vw, 100vw" />
            <div className="hs-card-body">
              <h3>{tr(item.title, ctx.lang)}</h3>
              <Prose text={item.text} lang={ctx.lang} />
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Testimonials({ b, ctx }: { b: Of<'testimonials'>; ctx: Ctx }) {
  return (
    <Section block={b}>
      <Title text={b.title} ctx={ctx} />
      <ul className="hs-quotes">
        {b.items.map((item, i) => (
          <li key={i}>
            <figure>
              <blockquote>
                <p>{tr(item.quote, ctx.lang)}</p>
              </blockquote>
              <figcaption>{item.author}</figcaption>
            </figure>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function Contact({ ctx }: { ctx: Ctx }) {
  const p = ctx.pkg.property;
  return (
    <address className="hs-contact">
      <span>{p.name}</span>
      <span>
        {p.address}, {p.city}
      </span>
      {p.phone && (
        <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>
          {ctx.t.phone}: {p.phone}
        </a>
      )}
      {p.email && (
        <a href={`mailto:${p.email}`}>
          {ctx.t.email}: {p.email}
        </a>
      )}
    </address>
  );
}

function Location({ b, ctx }: { b: Of<'location'>; ctx: Ctx }) {
  return (
    <Section block={b} className="hs-split">
      <div>
        <Title text={b.title} ctx={ctx} />
        {b.text && <Prose text={b.text} lang={ctx.lang} />}
      </div>
      <Contact ctx={ctx} />
    </Section>
  );
}

function Faq({ b, ctx }: { b: Of<'faq'>; ctx: Ctx }) {
  return (
    <Section block={b}>
      <Title text={b.title} ctx={ctx} />
      <div className="hs-faq-list">
        {b.items.map((item, i) => (
          <details key={i}>
            <summary>{tr(item.question, ctx.lang)}</summary>
            <Prose text={item.answer} lang={ctx.lang} />
          </details>
        ))}
      </div>
    </Section>
  );
}

function Text({ b, ctx }: { b: Of<'text'>; ctx: Ctx }) {
  return (
    <Section block={b} className="hs-narrow">
      <Title text={b.title} ctx={ctx} />
      <Prose text={b.text} lang={ctx.lang} />
    </Section>
  );
}

/** One block of a page; `h1` makes a hero carry the page heading. */
export function Block({ block, ctx, h1 }: { block: SiteBlock; ctx: Ctx; h1: boolean }) {
  switch (block.kind) {
    case 'hero':
      return <Hero b={block} ctx={ctx} h1={h1} />;
    case 'story':
    case 'restaurant':
      return <Feature b={block} ctx={ctx} />;
    case 'rooms':
      return <Rooms b={block} ctx={ctx} />;
    case 'gallery':
      return <Gallery b={block} ctx={ctx} />;
    case 'offers':
      return <Offers b={block} ctx={ctx} />;
    case 'testimonials':
      return <Testimonials b={block} ctx={ctx} />;
    case 'location':
      return <Location b={block} ctx={ctx} />;
    case 'faq':
      return <Faq b={block} ctx={ctx} />;
    case 'text':
      return <Text b={block} ctx={ctx} />;
  }
}
