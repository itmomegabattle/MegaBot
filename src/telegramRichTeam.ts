const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lines = (value: string) => escapeHtml(value).replace(/\r\n|\r|\n/g, '<br>');

export function renderRichTeamNotification(category: string, text: string): string | undefined {
  if (category === 'availability_reminder') return '<h3>Отметь свою занятость на следующую неделю</h3>';
  if (category === 'broadcast') {
    const footer = text.lastIndexOf('\n\n*Автор:* ');
    const content = footer >= 0 ? text.slice(0, footer) : text;
    const title = /^\*([^\n]+)\*\n\n/.exec(content);
    const author = footer >= 0 ? text.slice(footer + '\n\n*Автор:* '.length) : '';
    const username = / \(@([a-zA-Z0-9_]{1,32})\)$/.exec(author);
    const authorHtml = username
      ? escapeHtml(author.slice(0, username.index)) + ' (<a href="https://t.me/' + username[1] + '">@' + username[1] + '</a>)'
      : escapeHtml(author);
    return (title ? '<h1>' + escapeHtml(title[1]) + '</h1>' : '')
      + '<p>' + lines(content.slice(title?.[0].length || 0)) + '</p>'
      + (author ? '<h6>Автор: ' + authorHtml + '</h6>' : '');
  }
  if (category === 'birthday_reminder') {
    const summary = /^(Сегодня|Завтра) день рождения у (.+?)!(?: Исполняется (\d+) лет\.)?$/m.exec(text);
    const heading = summary?.[1] === 'Завтра' ? 'Скоро Happy Birthday!' : 'Happy Birthday!';
    if (!summary) return '<h1>' + heading + '</h1><p>' + lines(text) + '</p>';
    const age = Number(summary[3]);
    const tail = age % 100;
    const unit = tail >= 11 && tail <= 14 ? 'лет' : age % 10 === 1 ? 'год' : [2, 3, 4].includes(age % 10) ? 'года' : 'лет';
    const gift = /Сбор на подарок: переводите на (.+) по номеру ([+\d ()-]+)\.\nДо (\d+(?:\.\d+)?) ₽[^\n]*\n⏰ Дедлайн: (\d{2})\.(\d{2})\.(\d{4}) в 19:00/.exec(text);
    let collection = '';
    if (gift) {
      const [, bank, phone, amount, day, month, year] = gift;
      const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
        .format(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
      collection = '<p>По желанию можно скинуться на подарок от команды:</p><table><tr><th>' + escapeHtml(bank)
        + '</th><td><tg-button type="copy_text" text="' + phone + '">' + phone + '</tg-button></td></tr>'
        + '<tr><th>Сумма</th><td>До ' + amount + ' рублей, как по кайфу</td></tr>'
        + '<tr><th>Дедлайн</th><td>' + date + ', 19:00</td></tr></table>';
    } else if (text.includes('Сбор на подарок завершён')) {
      collection = '<p>Сбор на подарок завершён.</p>';
    }
    return '<h1>' + heading + '</h1><p>' + summary[1] + ' день рождения отмечает ' + escapeHtml(summary[2]) + '!'
      + (summary[3] ? ' Исполняется ' + age + ' ' + unit + '.' : '') + '</p>'
      + collection + '<p><b>Давайте поздравим как следует!</b></p>';
  }
}
