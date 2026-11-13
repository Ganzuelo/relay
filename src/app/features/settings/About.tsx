// The app version. The bridge has no call for it; the old app read VITE_APP_VERSION at build time, which no build
// sets, so it always showed its 0.1.0 fallback. This shows the variable when a build sets it, and says so when not.
import { Card } from '../../components/controls';
import { Row, Rows } from './rows';

const version = import.meta.env.VITE_APP_VERSION as string | undefined;

export function About() {
  return (
    <Card>
      <Rows>
        <Row title="Relay" control={<span className="text-[13px] text-muted-foreground">{version ? `Version ${version}` : 'Version not reported by this build'}</span>} />
      </Rows>
    </Card>
  );
}
