/**
 * Chat on phones: a round button floating at the right end of the tab bar's row. Down there it is
 * always in the same place and never lies over the list, the composer, a toast or the bulk bar; it
 * goes under sheets and steps aside with the tab bar when the keyboard is up. Outlined, not filled:
 * adding an expense stays the loudest thing on the screen.
 */
import { t } from '../i18n';
import { linkTo } from '../router';
import { IconChat } from './Icons';

export default function ChatButton() {
  return (
    <a class="rbtn chat-fab" href="/chat" aria-label={t('nav.chat')} onClick={linkTo('/chat')}>
      <IconChat />
    </a>
  );
}
