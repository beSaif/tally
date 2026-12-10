/**
 * Empty Home: three example lines to tap. A tap puts the line in the composer, ready to send or
 * change; simple lines like these are read on the device, key or not.
 */
import { t } from '../i18n';
import { composerFocusRequest, composerText } from '../lib/capture';

export default function ExampleChips() {
  const examples = t('home.examples').split('|');
  return (
    <div class="chips examples" role="group" aria-label={t('home.examplesLabel')}>
      {examples.map((line) => (
        <button
          key={line}
          type="button"
          class="pill example"
          onClick={() => {
            composerText.value = line;
            composerFocusRequest.value++;
          }}
        >
          {line}
        </button>
      ))}
    </div>
  );
}
