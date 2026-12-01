export function registryReader(provider, accessControl, didRegistry, credentialStatus) {
  return async (anchor, header) => {
    const blockTag = await provider.send("eth_blockNumber", []);
    const [issuerApproved, holder, record, active] = await Promise.all([
      accessControl.isIssuer(header.issuer, { blockTag }),
      didRegistry.getDID(header.holder, { blockTag }),
      credentialStatus.getCredential(anchor, { blockTag }),
      credentialStatus.isValid(anchor, { blockTag }),
    ]);
    return { issuerApproved, holderActive: holder.active, controller: holder.controller, record, active };
  };
}
