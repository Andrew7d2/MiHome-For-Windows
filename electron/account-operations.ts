/* 队列外等待认证保存，避免互相阻塞。 */
export async function forgetAccountAfterPersistence(
  vault: { forget: (id: string) => Promise<void> },
  id: string,
  persistence: Promise<unknown>,
): Promise<void> {
  await persistence.catch(() => {});
  await vault.forget(id);
}
