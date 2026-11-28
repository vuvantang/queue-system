export type TicketData = {
  ticket: string;
  service: string;
  area: string;
  org: string;
  date: string;
  time: string;
  waiting: number;
  logo: string | null;
};

export type LogoFile = { ext: 'png' | 'jpg' | 'jpeg' | 'gif'; bytes: Buffer };

export type TemplateError = { message: string; line?: number; column?: number };

export type RenderResult = { ok: true; png: Buffer } | { ok: false; errors: TemplateError[] };

/** Message posted to the worker. */
export type WorkerJob = { id: number; template: string; data: TicketData; logo?: LogoFile };

/** Message posted back by the worker. */
export type WorkerReply = { id: number; result: RenderResult };
