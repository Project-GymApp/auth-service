/** Who did something to an operator's access: another operator, or whoever runs the server. */
export type OperatorAuthor = { readonly type: 'OPERATOR'; readonly id: string } | { readonly type: 'SERVER' };
