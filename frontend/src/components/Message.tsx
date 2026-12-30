import type { ReactNode } from 'react';

/** A page with nothing to do but read. */
export function Message(props: { title: string; text: string; children?: ReactNode }) {
  return (
    <section className="panel glass stack enter">
      <h1>{props.title}</h1>
      <p className="muted">{props.text}</p>
      {props.children}
    </section>
  );
}
