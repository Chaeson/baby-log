# BabyLog app notifications

The MVP stores notification preferences per child in DynamoDB. The scheduled Lambda checks once per minute (Seoul time) for:

- a configured feeding interval since that child's latest feeding record;
- an opted-in 6-hour urine or 12-hour stool record check;
- each enabled supplement's individual daily times (up to eight per supplement).

Each reminder is deduplicated against the event or scheduled time that caused it. Recording a new event starts a new reminder interval. The title is the child's name so caregivers of several children know whose reminder it is; the body is only the category, without amounts, times or supplement names. Text is phrased as a gentle record check, not a medical warning. All reminders are optional and disabled until a caregiver saves their choices.

The API and scheduler send through Amazon SNS Mobile Push. Device tokens are exchanged for SNS endpoints and only the endpoint ARN is stored with the family and authenticated caregiver. The APNs signing key is not stored in this repository.

## Apple setup required before push delivery

1. The Apple Developer team for `link.chaeson.babylog` must support Push Notifications. A paid Apple Developer Program membership is normally required; a Personal Team cannot issue APNs credentials. The Debug configuration intentionally omits the entitlement so the app can still be installed with a Personal Team. Release builds include the APNs entitlement.
2. In Apple Developer, enable the Push Notifications capability for the BabyLog App ID and create an APNs authentication key (`.p8`). Keep the private key out of the repository.
3. In AWS SNS, create one platform application using the iOS bundle ID and APNs key, team ID, and key ID. Use APNS_SANDBOX for device development and APNS for TestFlight/App Store builds.
4. Deploy with `PUSH_PLATFORM_APPLICATION_ARN` set to the SNS platform application ARN. The serverless parameter defaults to empty, which leaves push delivery safely disabled.
5. Run `npm run sync:mobile` in `web`, open the iOS project, and sign it with the matching Apple team and provisioning profile. Reinstall the app, sign in, and enable notifications in Settings.

The current MVP supports native iOS push. Android requires a Firebase project, `google-services.json`, and an FCM platform application in SNS before enabling Android registration. Browser push is not included.

## Cost notes

The scheduler invokes one small Lambda once per minute, about 43,200 invocations per 30-day month. At low family counts this is generally within AWS Lambda's free request allowance; DynamoDB is on-demand and queries a sparse settings index. SNS mobile push has no large fixed monthly charge, but AWS pricing and regional allowances can change. Confirm the account's current AWS pricing before enabling push at scale.
