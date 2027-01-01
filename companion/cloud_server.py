"""Cloud coordinator entry point. Deploy behind an HTTPS reverse proxy."""
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps/backend/src'))

if __name__ == '__main__':
    from dotenv import load_dotenv
    import uvicorn
    from story_studio.cloud.coordinator import create_cloud_app
    load_dotenv(os.getenv('FLOW_STUDIO_ENV_FILE') or Path(__file__).resolve().parents[1] / '.env', override=False)
    app = create_cloud_app()
    uvicorn.run(app, host='0.0.0.0', port=int(os.getenv('PORT') or os.getenv('FLOW_CLOUD_PORT', '8080')), access_log=False, log_level='warning')
