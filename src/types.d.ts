declare module '*.css' {
  const text: string;
  export default text;
}

/** The parts of Safari's extension API in use. */
declare namespace browser {
  namespace runtime {
    const id: string;
    interface Sender { id?: string }
    type Listener = (message: unknown, sender: Sender, respond: (value: unknown) => void) => void;
    const onMessage: { addListener(listener: Listener): void; removeListener(listener: Listener): void };
  }
  namespace tabs {
    interface Tab { id?: number; url?: string; status?: string }
    function query(filter: { active: boolean; currentWindow: boolean }): Promise<Tab[]>;
    function sendMessage(tab: number, message: unknown): Promise<unknown>;
    function create(options: { url: string }): Promise<Tab>;
    function reload(tab: number): Promise<void>;
  }
  namespace permissions {
    interface Set { origins: string[] }
    function contains(set: Set): Promise<boolean>;
    function request(set: Set): Promise<boolean>;
  }
}
