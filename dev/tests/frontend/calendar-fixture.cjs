// The first selectable cell is the first date after the form's lower bound.
// Count forward through the calendar to keep the existing quote amounts exact.
async function chooseOrderDays(page, days, trigger = page.getByRole("button", { name: "انتخاب تاریخ", exact: true })) {
  await trigger.click();
  const calendar = page.locator(".pc-calendar:visible");
  await calendar.waitFor();
  const dates = calendar.locator(".pc-calendar-day:enabled");
  let remaining = days;
  for (let month = 0; month < Math.ceil(days / 28) + 1; month += 1) {
    const count = await dates.count();
    if (count >= remaining) {
      await dates.nth(remaining - 1).click();
      return;
    }
    remaining -= count;
    await calendar.getByRole("button", { name: "ماه بعد", exact: true }).click();
  }
  throw new Error(`No selectable date for ${days} order days`);
}

module.exports = { chooseOrderDays };
