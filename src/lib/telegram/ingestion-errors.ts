/** A source document that cannot become valid on retry without different bytes. */
export class PermanentIngestionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentIngestionInputError";
  }
}
