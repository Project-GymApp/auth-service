/** What the set-up page shows: whose link it is and the key to link to the phone. */
export interface Enrolment {
  readonly name: string;
  readonly email: string;
  readonly key: string;
  readonly uri: string;
}
