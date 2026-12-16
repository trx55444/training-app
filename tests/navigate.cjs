// Follow the same primary / secondary navigation used on desktop and mobile.
async function openTab(page, name) {
  const results = { Postep: 'Postęp', Analityka: 'Analityka', Testy: 'Testy MAX' };
  if (results[name]) {
    const target = page.getByRole('tab', { name: results[name], exact: true });
    if (!await target.isVisible()) await page.getByRole('tab', { name: 'Wyniki', exact: true }).click();
    await target.click();
  } else if (name === 'Kopie') {
    await page.getByRole('button', { name: 'Ustawienia i kopie', exact: true }).click();
  } else {
    await page.getByRole('tab', { name, exact: true }).click();
  }
}
module.exports = { openTab };
